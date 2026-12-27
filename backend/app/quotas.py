"""Account quota, checkup limit aur disease-selection rules — server-side single source of truth.

Business rules (client sirf display karta hai, enforcement yahan hoti hai):
  - Ek account maximum 5 names (members) add kar sakta hai, minimum 1 rehna zaroori hai.
  - Har account ke liye maximum 20 checkups (assessments) PER MONTH allowed hain — sab names
    mila kar (per-name nahi). Calendar month ke start par counter automatically reset hota hai.
  - Har checkup ke baad 30-day follow-up reminder due hota hai (in-app, rule-based).
  - Selected diseases registry se validate hote hain, inference gates (age/gender) bhi check hote hain.
  - Sirf selected diseases ke screening answers save hote hain aur dashboard pe unka risk dikhta hai.
"""
from datetime import date, datetime, timedelta
from typing import Iterable

from fastapi import HTTPException
from sqlalchemy import func
from sqlalchemy.orm import Session

from ml.models.registry import DISEASE_REGISTRY, active_diseases

MIN_MEMBERS_PER_ACCOUNT = 1
MAX_MEMBERS_PER_ACCOUNT = 5
MAX_CHECKUPS_PER_ACCOUNT = 20
CHECKUP_REMINDER_DAYS = 30

# Depression PHQ-9 alag engine se chalta hai (registry mein nahi), par user checkbox se select karta hai.
DEPRESSION_KEY = "depression"
DEPRESSION_LABEL = "Depression (PHQ-9)"


def selectable_diseases() -> list[dict]:
    """UI checkbox list — registry-driven, naya disease sirf registry mein add karo."""
    items = [
        {
            "disease_key": cfg.disease_key,
            "label": cfg.label,
            "category": cfg.category,
            "min_age": cfg.min_age or None,
            "requires_gender": cfg.requires_gender,
            "screening_key": cfg.screening_key or None,
        }
        for cfg in active_diseases().values()
    ]
    items.append({
        "disease_key": DEPRESSION_KEY,
        "label": DEPRESSION_LABEL,
        "category": "mental_wellness",
        "min_age": None,
        "requires_gender": None,
        "screening_key": None,
    })
    return items


def allowed_selection_keys() -> set[str]:
    return set(active_diseases().keys()) | {DEPRESSION_KEY}


def default_selection() -> list[str]:
    """Purane clients (selected_diseases nahi bhejte) ke liye sab active diseases — back-compat."""
    return list(active_diseases().keys())


def validate_selection(keys: Iterable[str], age: int, gender: int) -> list[str]:
    """Selection ko registry + inference gates se validate karo. Empty selection reject."""
    if keys is None:
        return default_selection()
    if isinstance(keys, str) or not isinstance(keys, Iterable):
        raise HTTPException(status_code=422, detail="selected_diseases must be a list of disease keys")

    allowed = allowed_selection_keys()
    cleaned: list[str] = []
    for raw in keys:
        if not isinstance(raw, str):
            raise HTTPException(status_code=422, detail="Disease keys must be strings")
        key = raw.strip()
        if key not in allowed:
            raise HTTPException(status_code=422, detail=f"Unknown disease key: '{key}'")
        cfg = DISEASE_REGISTRY.get(key)
        if cfg is not None:
            if cfg.min_age and age < cfg.min_age:
                raise HTTPException(
                    status_code=422,
                    detail=f"{cfg.label} is available only for age {cfg.min_age}+",
                )
            if cfg.requires_gender is not None and gender != cfg.requires_gender:
                raise HTTPException(
                    status_code=422,
                    detail=f"{cfg.label} is available only for "
                           f"{'Female' if cfg.requires_gender == 0 else 'Male'}",
                )
        if key not in cleaned:
            cleaned.append(key)

    if not cleaned:
        raise HTTPException(status_code=422, detail="Select at least one disease to assess")
    return cleaned


def screening_keys_for(selected_diseases: Iterable[str]) -> set[str]:
    """Sirf selected diseases ke screening keys — baaki answers store/score nahi hone chahiye."""
    keys = set()
    for disease in selected_diseases:
        cfg = DISEASE_REGISTRY.get(disease)
        if cfg and cfg.screening_key:
            keys.add(cfg.screening_key)
    return keys


def normalize_name(name: str) -> str:
    """Case-insensitive duplicate check ke liye canonical form."""
    return " ".join((name or "").strip().split()).casefold()


def age_from_dob(dob: str | None) -> int | None:
    """YYYY-MM-DD date of birth se aaj ki date ke hisaab se poori age (years)."""
    if not dob:
        return None
    try:
        birth = date.fromisoformat(str(dob)[:10])
    except ValueError:
        return None
    today = date.today()
    years = today.year - birth.year - ((today.month, today.day) < (birth.month, birth.day))
    return years if years >= 0 else None


def valid_dob(dob: str | None) -> str | None:
    """DOB ko YYYY-MM-DD form mein validate karo; khaali/invalid → None."""
    if not dob:
        return None
    raw = str(dob).strip()
    if not raw:
        return None
    try:
        parsed = date.fromisoformat(raw[:10])
    except ValueError:
        raise HTTPException(status_code=422, detail="date_of_birth must be YYYY-MM-DD")
    return parsed.isoformat()


def member_count(db: Session, user_id: int) -> int:
    from backend.app.models.database import Member
    return db.query(func.count(Member.id)).filter(Member.user_id == user_id).scalar() or 0


def current_month_bounds() -> tuple[datetime, datetime]:
    """UTC calendar month [start, next_start) — isi window mein 20 checkups allowed hain."""
    now = datetime.utcnow()
    start = now.replace(day=1, hour=0, minute=0, second=0, microsecond=0)
    if start.month == 12:
        next_start = start.replace(year=start.year + 1, month=1)
    else:
        next_start = start.replace(month=start.month + 1)
    return start, next_start


def account_checkup_count(db: Session, user_id: int) -> int:
    """Account ka checkup count current calendar month mein — sab names mila kar (20 max/month)."""
    from backend.app.models.database import UserProfile
    start, next_start = current_month_bounds()
    return (
        db.query(func.count(UserProfile.id))
        .filter(
            UserProfile.user_id == user_id,
            UserProfile.created_at >= start,
            UserProfile.created_at < next_start,
        )
        .scalar()
        or 0
    )


def member_checkup_count(db: Session, member_id: int) -> int:
    """Ek specific name ke checkups (display ke liye; limit account-level hai)."""
    from backend.app.models.database import UserProfile
    return (
        db.query(func.count(UserProfile.id))
        .filter(UserProfile.member_id == member_id)
        .scalar()
        or 0
    )


def quota_summary(db: Session, user_id: int) -> dict:
    added = member_count(db, user_id)
    checkups = account_checkup_count(db, user_id)
    start, next_start = current_month_bounds()
    return {
        "min_members": MIN_MEMBERS_PER_ACCOUNT,
        "max_members": MAX_MEMBERS_PER_ACCOUNT,
        "members_added": added,
        "members_remaining": max(0, MAX_MEMBERS_PER_ACCOUNT - added),
        "max_checkups_per_month": MAX_CHECKUPS_PER_ACCOUNT,
        "checkups_used": checkups,
        "checkups_remaining": max(0, MAX_CHECKUPS_PER_ACCOUNT - checkups),
        "period_month": start.strftime("%Y-%m"),
        "period_start": start.strftime("%Y-%m-%d"),
        "period_end": (next_start.replace(day=1) - timedelta(days=1)).strftime("%Y-%m-%d"),
        "reminder_days": CHECKUP_REMINDER_DAYS,
    }


def reminder_for(
    name: str,
    account_checkups_used: int,
    next_checkup_due: datetime | None,
    member_checkups_used: int | None = None,
) -> dict:
    """Deterministic, rule-based checkup reminder — har assessment ke baad dikhaya jata hai."""
    remaining = max(0, MAX_CHECKUPS_PER_ACCOUNT - account_checkups_used)
    due_str = next_checkup_due.strftime("%Y-%m-%d") if next_checkup_due else None
    month = current_month_bounds()[0].strftime("%B %Y")
    who = f"{name} " if name else ""
    detail = f" ({member_checkups_used} for {name})" if member_checkups_used is not None and name else ""

    if remaining == 0:
        message = (
            f"Monthly checkup limit reached: 20 of 20 checkups completed in {month}{detail}. "
            "Counter resets on the 1st of next month."
        )
        status = "limit_reached"
    elif next_checkup_due and datetime.utcnow() > next_checkup_due:
        message = (
            f"{who}checkup was due on {due_str}. "
            f"This month ({month}): {account_checkups_used} of 20 used, {remaining} remaining."
        )
        status = "overdue"
    elif account_checkups_used == 0:
        message = (
            f"{who}0 of 20 monthly checkups used ({month}). "
            "Complete your first assessment to start tracking."
        )
        status = "start"
    else:
        message = (
            f"{who}assessment saved{detail}. This month ({month}): "
            f"{account_checkups_used} of 20 checkups used, {remaining} remaining. "
            f"Next reminder: {due_str} (every {CHECKUP_REMINDER_DAYS} days)."
        )
        status = "scheduled"

    return {
        "status": status,
        "message": message,
        "checkups_used": account_checkups_used,
        "checkups_remaining": remaining,
        "member_checkups_used": member_checkups_used,
        "month": month,
        "next_checkup_due": due_str,
    }


def next_due_date() -> datetime:
    return datetime.utcnow() + timedelta(days=CHECKUP_REMINDER_DAYS)


def serialize_member(db: Session, member) -> dict:
    """Member + uske checkup quota/reminder + latest prediction id (dashboard dropdown ke liye)."""
    from backend.app.models.database import PredictionResult, UserProfile

    used = member_checkup_count(db, member.id)
    account_used = account_checkup_count(db, member.user_id)
    latest = (
        db.query(PredictionResult.id)
        .join(UserProfile, PredictionResult.user_profile_id == UserProfile.id)
        .filter(UserProfile.member_id == member.id)
        .order_by(PredictionResult.created_at.desc(), PredictionResult.id.desc())
        .first()
    )
    return {
        "id": member.id,
        "name": member.name,
        "date_of_birth": member.date_of_birth,
        "age": age_from_dob(member.date_of_birth),
        "selected_diseases": list(member.selected_diseases or []),
        "checkups_used": used,
        "checkups_remaining": max(0, MAX_CHECKUPS_PER_ACCOUNT - account_used),
        "last_checkup_at": str(member.last_checkup_at) if member.last_checkup_at else None,
        "next_checkup_due": str(member.next_checkup_due) if member.next_checkup_due else None,
        "latest_prediction_id": latest[0] if latest else None,
        "reminder": reminder_for(member.name, account_used, member.next_checkup_due, used),
    }
