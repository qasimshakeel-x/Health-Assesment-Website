"""Named profiles ("members") under one account — 5 names max, 20 checkups max per account.

Rules are enforced here (and in predict.py), never trusted from the browser:
  - name unique per account (case-insensitive), 1..100 chars
  - selected_diseases non-empty + valid registry keys (gates checked on assessment)
  - max 5 members per account, min 1 (last member cannot be deleted)
  - 20 checkups total per account, shared across all names
  - 30-day rule-based checkup reminder after each assessment
"""
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from backend.app.middleware.auth import get_current_user
from backend.app.models.database import get_db, User, Member
from backend.app.quotas import (
    MAX_MEMBERS_PER_ACCOUNT,
    MIN_MEMBERS_PER_ACCOUNT,
    allowed_selection_keys,
    default_selection,
    member_count,
    normalize_name,
    quota_summary,
    selectable_diseases,
    serialize_member,
    valid_dob,
)

router = APIRouter()


class MemberCreate(BaseModel):
    name: str = Field(..., min_length=1, max_length=100)
    selected_diseases: list[str] = Field(default_factory=default_selection)
    date_of_birth: str | None = None


class MemberUpdate(BaseModel):
    name: str | None = Field(None, min_length=1, max_length=100)
    selected_diseases: list[str] | None = None
    date_of_birth: str | None = None


def _clean_name(raw: str) -> str:
    name = " ".join((raw or "").strip().split())
    if not name:
        raise HTTPException(status_code=422, detail="Name cannot be empty")
    if len(name) > 100:
        raise HTTPException(status_code=422, detail="Name must be 100 characters or fewer")
    return name


def _clean_selection(keys: list[str] | None) -> list[str]:
    selected = default_selection() if keys is None else keys
    allowed = allowed_selection_keys()
    out: list[str] = []
    for raw in selected:
        key = raw.strip() if isinstance(raw, str) else ""
        if key not in allowed:
            raise HTTPException(status_code=422, detail=f"Unknown disease key: '{raw}'")
        if key not in out:
            out.append(key)
    if not out:
        raise HTTPException(status_code=422, detail="Select at least one disease")
    return out


def _get_owned_member(db: Session, member_id: int, user_id: int) -> Member:
    member = db.query(Member).filter(Member.id == member_id, Member.user_id == user_id).first()
    if member is None:
        raise HTTPException(status_code=404, detail="Name not found")
    return member


def _ensure_unique_name(db: Session, user_id: int, name: str, exclude_id: int | None = None):
    key = normalize_name(name)
    query = db.query(Member).filter(Member.user_id == user_id)
    if exclude_id is not None:
        query = query.filter(Member.id != exclude_id)
    for existing in query.all():
        if normalize_name(existing.name) == key:
            raise HTTPException(
                status_code=409,
                detail=f"'{name}' is already added on this account",
            )


@router.get("")
def list_members(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Account ke saare names + quota counters + disease checkbox catalog."""
    members = (
        db.query(Member)
        .filter(Member.user_id == current_user.id)
        .order_by(Member.created_at.asc(), Member.id.asc())
        .all()
    )
    return {
        "members": [serialize_member(db, m) for m in members],
        "quota": quota_summary(db, current_user.id),
        "selectable_diseases": selectable_diseases(),
    }


@router.post("", status_code=201)
def create_member(
    data: MemberCreate,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Naya naam + uske liye selected diseases save karo (max 5 per account)."""
    name = _clean_name(data.name)
    selection = _clean_selection(data.selected_diseases)

    # Row lock: concurrent requests ek hi account par 5-name limit tod na sakein
    db.query(User).filter(User.id == current_user.id).with_for_update().first()
    used = member_count(db, current_user.id)
    if used >= MAX_MEMBERS_PER_ACCOUNT:
        raise HTTPException(
            status_code=403,
            detail=f"Maximum {MAX_MEMBERS_PER_ACCOUNT} names allowed per account "
                   f"({used} already added). Delete a name to add another.",
        )
    _ensure_unique_name(db, current_user.id, name)

    member = Member(
        user_id=current_user.id,
        name=name,
        selected_diseases=selection,
        date_of_birth=valid_dob(data.date_of_birth),
    )
    db.add(member)
    db.commit()
    db.refresh(member)
    return {
        "member": serialize_member(db, member),
        "quota": quota_summary(db, current_user.id),
    }


@router.put("/{member_id}")
def update_member(
    member_id: int,
    data: MemberUpdate,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Name ya selected diseases update karo (existing assessments history safe rehti hai)."""
    member = _get_owned_member(db, member_id, current_user.id)
    if data.name is not None:
        name = _clean_name(data.name)
        _ensure_unique_name(db, current_user.id, name, exclude_id=member.id)
        member.name = name
    if data.selected_diseases is not None:
        member.selected_diseases = _clean_selection(data.selected_diseases)
    if data.date_of_birth is not None:
        member.date_of_birth = valid_dob(data.date_of_birth)
    db.commit()
    db.refresh(member)
    return {
        "member": serialize_member(db, member),
        "quota": quota_summary(db, current_user.id),
    }


@router.delete("/{member_id}")
def delete_member(
    member_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Naam delete karo — last name delete nahi ho sakta (minimum 1 per account)."""
    db.query(User).filter(User.id == current_user.id).with_for_update().first()
    member = _get_owned_member(db, member_id, current_user.id)
    if member_count(db, current_user.id) <= MIN_MEMBERS_PER_ACCOUNT:
        raise HTTPException(
            status_code=403,
            detail=f"At least {MIN_MEMBERS_PER_ACCOUNT} name is required on an account",
        )
    name = member.name
    db.delete(member)  # cascade: us naam ke assessment snapshots + results
    db.commit()
    return {"deleted": name, "quota": quota_summary(db, current_user.id)}


@router.get("/reminders/summary")
def get_reminders(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """In-app checkup reminders (due / overdue / scheduled) har naam ke liye."""
    members = (
        db.query(Member)
        .filter(Member.user_id == current_user.id)
        .order_by(Member.next_checkup_due.asc().nullslast(), Member.id.asc())
        .all()
    )
    return {
        "reminders": [serialize_member(db, m)["reminder"] for m in members],
        "quota": quota_summary(db, current_user.id),
    }
