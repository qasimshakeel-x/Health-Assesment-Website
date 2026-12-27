"""Prediction routes — submit health profile, get latest results."""
from datetime import datetime
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from sqlalchemy.orm import Session, joinedload
from backend.app.models.database import (
    get_db, User, Member, UserProfile, PredictionResult, SHAPExplanation,
    ScreeningResponse, DiseaseRiskResult,
)
from backend.app.schemas.user import HealthProfileInput, DISCLAIMER
from backend.app.middleware.auth import get_current_user
from backend.app.limiter import limiter
from backend.app.quotas import (
    MAX_CHECKUPS_PER_ACCOUNT,
    MAX_MEMBERS_PER_ACCOUNT,
    account_checkup_count,
    member_checkup_count,
    next_due_date,
    normalize_name,
    quota_summary,
    reminder_for,
    screening_keys_for,
    validate_selection,
    age_from_dob,
    valid_dob,
)
from ml.models.registry import DISEASE_REGISTRY
from ml.predict import band_for, DISCLAIMER as ML_DISCLAIMER

import json
import numpy as np

router = APIRouter()


def to_float(val):
    """Convert numpy/pandas types to native Python float."""
    if val is None:
        return None
    if isinstance(val, (np.floating, np.integer)):
        return float(val)
    return float(val)


def _registry_order(disease_key: str) -> int:
    """Disease_risk_results ko registry order mein sort (dashboard cards ka order)."""
    for i, key in enumerate(DISEASE_REGISTRY.keys()):
        if key == disease_key:
            return i
    return 999


def _model_meta(key: str, risk_percent) -> dict:
    """Per-row `band`/`see_doctor`/`disclaimer` (ML_TRAINING.md §7: every risk carries these).

    Only ML-scored diseases (`scoring=="ml"`) get a model-derived band, and only when a
    `ml/train.py` artifact exists (colorectal is NO_REAL_DATA → no band). Rule-based screeners
    (gad7/sleep_apnea/metabolic_syndrome/burnout) stay band-less."""
    cfg = DISEASE_REGISTRY.get(key)
    if cfg is None or cfg.scoring != "ml":
        return {"band": None, "see_doctor": None, "disclaimer": None}
    band = band_for(key, (to_float(risk_percent) or 0.0) / 100.0)
    if band is None:
        return {"band": None, "see_doctor": None, "disclaimer": None}
    return {"band": band, "see_doctor": band == "high", "disclaimer": ML_DISCLAIMER}


def risk_rows_from_results(results: dict) -> list:
    """Pipeline output → 05-API-SPEC §9 `disease_risk_results` array shape."""
    rows = []
    for key, item in (results.get("disease_risks") or {}).items():
        # Engine already returns band/see_doctor for artifact diseases — prefer it, else derive.
        meta = _model_meta(key, item.get("risk_percent"))
        rows.append({
            "disease_key": key,
            "label": item.get("label") or (DISEASE_REGISTRY[key].label if key in DISEASE_REGISTRY else key),
            "category": item.get("category"),
            "risk_percent": to_float(item.get("risk_percent")),
            "risk_label": item.get("risk_label"),
            "confidence": to_float(item.get("confidence")),
            "band": item.get("band") or meta["band"],
            "see_doctor": item.get("see_doctor") if item.get("see_doctor") is not None else meta["see_doctor"],
            "disclaimer": item.get("disclaimer") or meta["disclaimer"],
        })
    rows.sort(key=lambda r: _registry_order(r["disease_key"]))
    return rows


def risk_rows_from_db(rows) -> list:
    """DiseaseRiskResult ORM rows → same array shape (label registry se).

    `band`/`see_doctor` stored nahi hote (04-DATA-MODEL), isliye yahan artifact threshold se
    dobara derive karte hain taake reload pe bhi wahi model flags dikhein."""
    out = []
    for r in rows:
        cfg = DISEASE_REGISTRY.get(r.disease_key)
        meta = _model_meta(r.disease_key, r.risk_percent)
        out.append({
            "disease_key": r.disease_key,
            "label": cfg.label if cfg else r.disease_key.replace("_", " ").title(),
            "category": r.category,
            "risk_percent": to_float(r.risk_percent),
            "risk_label": r.risk_label,
            "confidence": to_float(r.confidence),
            "band": meta["band"],
            "see_doctor": meta["see_doctor"],
            "disclaimer": meta["disclaimer"],
        })
    out.sort(key=lambda r: _registry_order(r["disease_key"]))
    return out


def _owned_member_for_name(db: Session, user_id: int, name: str) -> Member | None:
    key = normalize_name(name)
    for m in db.query(Member).filter(Member.user_id == user_id).all():
        if normalize_name(m.name) == key:
            return m
    return None


@router.post("", response_model=dict)
@limiter.limit("10/minute")
def submit_prediction(
    request: Request,
    response: Response,
    data: HealthProfileInput,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    """Save a named assessment (member + selected diseases) and run the ML pipeline.

    Server-side rules:
      - 5 names max per account, 20 checkups max per account (shared across all names)
      - selected diseases validated against registry + age/gender gates
      - only selected diseases' screening answers + risk rows + SHAP are saved
      - 30-day follow-up reminder recorded on the member after every assessment
    """
    from backend.app.main import ml_pipeline

    user_id = current_user.id

    # Account row lock: concurrent submissions cannot bypass the 20-checkup quota.
    db.query(User).filter(User.id == user_id).with_for_update().first()

    used_checkups = account_checkup_count(db, user_id)
    if used_checkups >= MAX_CHECKUPS_PER_ACCOUNT:
        raise HTTPException(
            status_code=403,
            detail=f"Monthly checkup limit reached: {MAX_CHECKUPS_PER_ACCOUNT} of "
                   f"{MAX_CHECKUPS_PER_ACCOUNT} checkups used this month on this account. "
                   "The counter resets on the 1st of next month.",
        )

    # 1. Resolve the named person (member) for this checkup.
    if data.member_id is not None:
        member = (
            db.query(Member)
            .filter(Member.id == data.member_id, Member.user_id == user_id)
            .first()
        )
        if member is None:
            raise HTTPException(status_code=404, detail="Name not found on this account")
    else:
        member = _owned_member_for_name(db, user_id, data.name)
        if member is None:
            existing_members = (
                db.query(Member).filter(Member.user_id == user_id)
                .with_for_update().all()
            )
            if len(existing_members) >= MAX_MEMBERS_PER_ACCOUNT:
                raise HTTPException(
                    status_code=403,
                    detail=f"Maximum {MAX_MEMBERS_PER_ACCOUNT} names allowed per account "
                           f"({len(existing_members)} already added). "
                           "Select an existing name or delete one to add another.",
                )
            member = Member(user_id=user_id, name=" ".join(data.name.strip().split()),
                            selected_diseases=[])
            db.add(member)
            db.flush()

    # Basic Info name is the saved name for this person (case-insensitive uniqueness).
    clean_name = " ".join(data.name.strip().split())
    if normalize_name(clean_name) != normalize_name(member.name):
        other = _owned_member_for_name(db, user_id, clean_name)
        if other is not None and other.id != member.id:
            raise HTTPException(
                status_code=409,
                detail=f"'{clean_name}' is already added on this account",
            )
        member.name = clean_name

    # Date of birth calendar se aaye to member mein save karo aur age wahi se update karo.
    if data.date_of_birth:
        dob = valid_dob(data.date_of_birth)
        computed_age = age_from_dob(dob)
        if computed_age is None or computed_age < 18 or computed_age > 120:
            raise HTTPException(
                status_code=422,
                detail="Age from date of birth must be between 18 and 120",
            )
        member.date_of_birth = dob
        data.age = computed_age

    # 2. Validate selected diseases (gates included) + filter screening answers.
    raw_selection = data.selected_diseases
    if raw_selection is None and member.selected_diseases:
        raw_selection = member.selected_diseases
    selection = validate_selection(raw_selection, data.age, data.gender)
    allowed_keys = screening_keys_for(selection)
    screened = {
        key: payload for key, payload in (data.screening_responses or {}).items()
        if key in allowed_keys
    }
    member.selected_diseases = selection

    try:
        # 3. Assessment snapshot linked to member + selected diseases.
        profile = UserProfile(
            user_id=user_id,
            member_id=member.id,
            selected_diseases=selection,
            name=clean_name,
            age=data.age,
            gender=data.gender,
            height=data.height,
            weight=data.weight,
            sleep_hours=data.sleep_hours,
            exercise_level=data.exercise_level,
            smoking=data.smoking,
            alcohol=data.alcohol,
            family_history=data.family_history,
            phq9=data.phq9,
            # Phase 2-5 inputs (06-DISEASE-MODULES) — engines inhein norm_profile se padhte hain
            bp_systolic=data.bp_systolic,
            bp_diastolic=data.bp_diastolic,
            waist_circumference=data.waist_circumference,
            diet_quality=data.diet_quality,
        )
        db.add(profile)
        db.flush()

        # Screening rows (04-DATA-MODEL §2): sirf selected diseases ke answers save karo.
        for key, payload in screened.items():
            db.add(ScreeningResponse(
                user_profile_id=profile.id,
                screening_key=key,
                responses=payload,
            ))

        # Run ML pipeline with filtered screening answers.
        pipeline_input = data.model_dump()
        pipeline_input["screening_responses"] = screened
        results = ml_pipeline.run_pipeline(pipeline_input)

        # Save prediction (convert numpy types to native Python)
        prediction = PredictionResult(
            user_profile_id=profile.id,
            diabetes_risk=to_float(results["disease_risks"].get("diabetes", {}).get("risk_percent")),
            heart_risk=to_float(results["disease_risks"].get("heart", {}).get("risk_percent")),
            hypertension_risk=to_float(results["disease_risks"].get("hypertension", {}).get("risk_percent")),
            obesity_risk=to_float(results["disease_risks"].get("obesity", {}).get("risk_percent")),
            biological_age=to_float(results["biological_age"]["biological_age"]),
            longevity_score=to_float(results["longevity_score"]["score"]),
            depression_level=str(results["depression"]["severity"]),
            depression_confidence=to_float(results["depression"]["confidence"])
        )
        db.add(prediction)
        db.flush()

        # Sirf selected diseases ke normalized risk rows save/display karo.
        disease_rows = [
            r for r in risk_rows_from_results(results)
            if r["disease_key"] in selection
        ]
        for row in disease_rows:
            db.add(DiseaseRiskResult(
                prediction_id=prediction.id,
                disease_key=row["disease_key"],
                category=row["category"],
                risk_percent=max(0.0, min(100.0, float(row["risk_percent"] or 0.0))),
                risk_label=str(row["risk_label"] or "Low Risk"),
                confidence=row["confidence"],
            ))

        # Per-disease SHAP — sirf saved diseases ke liye.
        saved_keys = {r["disease_key"] for r in disease_rows}
        shap_all = results.get("shap_explanations") or {}
        if isinstance(shap_all, dict):
            shap_items = [(d, items) for d, items in shap_all.items() if d in saved_keys]
        else:  # legacy single-list protection
            shap_items = [("diabetes", shap_all)] if "diabetes" in saved_keys else []
        for disease_key, items in shap_items:
            for i, item in enumerate(items):
                db.add(SHAPExplanation(
                    prediction_id=prediction.id,
                    disease=disease_key,
                    feature_name=item["feature"],
                    shap_value=to_float(item["shap_value"]),
                    rank=i + 1,
                ))

        # Har assessment ke baad 30-day follow-up reminder set karo.
        now = datetime.utcnow()
        member.last_checkup_at = now
        member.next_checkup_due = next_due_date()
        db.commit()
    except Exception:
        db.rollback()
        raise

    total_used = used_checkups + 1
    reminder = reminder_for(
        member.name, total_used, member.next_checkup_due, member_checkup_count(db, member.id)
    )
    return {
        "profile_id": profile.id,
        "prediction_id": prediction.id,
        "member_id": member.id,
        "member_name": member.name,
        "selected_diseases": selection,
        "age": data.age,
        "quota": quota_summary(db, user_id),
        "reminder": reminder,
        "disclaimer": DISCLAIMER,
        "disease_risk_results": disease_rows,
        **results,
    }


def _check_owner(user_id: int, current_user: User):
    if user_id != current_user.id:
        raise HTTPException(status_code=403, detail="You can only view your own health data")


@router.get("/{user_id}/latest")
def get_latest_prediction(
    user_id: int,
    member_id: Optional[int] = Query(None, ge=1),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    """Get the latest prediction for an account, optionally filtered by selected name (member_id)."""
    _check_owner(user_id, current_user)
    query = (
        db.query(PredictionResult)
        .options(joinedload(PredictionResult.disease_risk_results))
        .join(UserProfile)
        .filter(UserProfile.user_id == user_id)
    )
    if member_id is not None:
        query = query.filter(UserProfile.member_id == member_id)
    prediction = query.order_by(PredictionResult.created_at.desc(), PredictionResult.id.desc()).first()
    if not prediction:
        raise HTTPException(status_code=404, detail="No predictions found")

    profile = prediction.profile
    age = profile.age if profile is not None else None
    member = profile.member if profile is not None else None
    selection = list(profile.selected_diseases or []) if profile is not None else []
    account_used = account_checkup_count(db, user_id)
    member_used = member_checkup_count(db, member.id) if member else None
    reminder = reminder_for(
        member.name if member else "",
        account_used,
        member.next_checkup_due if member else None,
        member_used,
    )

    return {
        "id": prediction.id,
        "member_id": member.id if member else None,
        "member_name": member.name if member else (profile.name if profile else None),
        "selected_diseases": selection,
        "age": age,
        "diabetes_risk": to_float(prediction.diabetes_risk),
        "heart_risk": to_float(prediction.heart_risk),
        "hypertension_risk": to_float(prediction.hypertension_risk),
        "obesity_risk": to_float(prediction.obesity_risk),
        "biological_age": to_float(prediction.biological_age),
        "longevity_score": to_float(prediction.longevity_score),
        "depression_level": prediction.depression_level,
        "depression_confidence": to_float(prediction.depression_confidence),
        "disease_risk_results": risk_rows_from_db(prediction.disease_risk_results),
        "created_at": str(prediction.created_at),
        "quota": quota_summary(db, user_id),
        "reminder": reminder,
        "disclaimer": DISCLAIMER
    }


@router.get("/{user_id}/history")
def get_prediction_history(
    user_id: int,
    member_id: Optional[int] = Query(None, ge=1),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    """Return prediction history (05-API-SPEC §4.4, latest first), optionally for one name."""
    _check_owner(user_id, current_user)
    query = (
        db.query(PredictionResult)
        .options(joinedload(PredictionResult.disease_risk_results))
        .join(UserProfile)
        .filter(UserProfile.user_id == user_id)
    )
    if member_id is not None:
        query = query.filter(UserProfile.member_id == member_id)
    predictions = query.order_by(PredictionResult.created_at.desc(), PredictionResult.id.desc()).limit(30).all()
    if not predictions:
        raise HTTPException(status_code=404, detail="No predictions found")

    items = []
    for p in predictions:
        items.append({
            "id": p.id,
            "member_id": p.profile.member_id if p.profile else None,
            "member_name": p.profile.member.name if (p.profile and p.profile.member) else None,
            "selected_diseases": list(p.profile.selected_diseases or []) if p.profile else [],
            "age": p.profile.age if p.profile is not None else None,
            "diabetes_risk": to_float(p.diabetes_risk),
            "heart_risk": to_float(p.heart_risk),
            "hypertension_risk": to_float(p.hypertension_risk),
            "obesity_risk": to_float(p.obesity_risk),
            "biological_age": to_float(p.biological_age),
            "longevity_score": to_float(p.longevity_score),
            "depression_level": p.depression_level,
            "disease_risk_results": risk_rows_from_db(p.disease_risk_results),
            "created_at": str(p.created_at),
        })
    return {"predictions": items, "disclaimer": DISCLAIMER}
