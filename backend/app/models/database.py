# Top-level imports
from sqlalchemy import (
    create_engine, Column, Integer, String, Float, Boolean,
    Text, ForeignKey, DateTime, CheckConstraint, Index, ARRAY, Computed,
    UniqueConstraint, inspect, text
)
from sqlalchemy.dialects.postgresql import JSONB, INTEGER as PG_INTEGER
from sqlalchemy.orm import declarative_base, relationship, sessionmaker
from datetime import datetime
import os

DATABASE_URL = os.getenv("DATABASE_URL", "postgresql://postgres:postgres@localhost:5432/longevity_platform")

engine = create_engine(DATABASE_URL, pool_pre_ping=True)
SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)
Base = declarative_base()


class User(Base):
    __tablename__ = "users"
    id = Column(Integer, primary_key=True, index=True)
    name = Column(String(100), nullable=False)
    email = Column(String(255), unique=True, nullable=False)
    password_hash = Column(Text, nullable=False)
    role = Column(String(20), default="user")
    age = Column(Integer, nullable=True)
    gender = Column(Integer, nullable=True)  # 0=Female, 1=Male
    created_at = Column(DateTime, default=datetime.utcnow)
    members = relationship("Member", back_populates="user", cascade="all, delete-orphan")
    profiles = relationship("UserProfile", back_populates="user", cascade="all, delete-orphan")


class Member(Base):
    """Ek account ke andar ek named person (family member / patient).

    5 names max per account, aur 20 checkups max per account (sab names mila kar) — enforcement quotas.py mein.
    Har checkup ka health snapshot UserProfile row mein member_id ke saath save hota hai,
    is liye purane assessment results / SHAP / reports / chat sab safe rehte hain.
    """
    __tablename__ = "members"
    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False)
    name = Column(String(100), nullable=False)
    selected_diseases = Column(ARRAY(String(50)), default=list, nullable=False)
    # Date of birth (YYYY-MM-DD) — age is se har baar current date ke hisaab se update hoti hai.
    date_of_birth = Column(String(10), nullable=True)
    last_checkup_at = Column(DateTime, nullable=True)
    next_checkup_due = Column(DateTime, nullable=True)  # last checkup + 30 days (rule-based reminder)
    created_at = Column(DateTime, default=datetime.utcnow)

    user = relationship("User", back_populates="members")
    profiles = relationship("UserProfile", back_populates="member", cascade="all, delete-orphan")

    __table_args__ = (
        UniqueConstraint("user_id", "name", name="uq_members_user_name"),
        Index("idx_members_user_id", "user_id"),
    )


class UserProfile(Base):
    __tablename__ = "user_profiles"
    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False)
    member_id = Column(Integer, ForeignKey("members.id", ondelete="CASCADE"), nullable=True, index=True)
    # Is assessment ke liye selected diseases ka snapshot (dashboard/PDF history ke liye)
    selected_diseases = Column(ARRAY(String(50)), default=list, nullable=False)
    name = Column(String(100), nullable=False)
    age = Column(Integer, nullable=False)
    gender = Column(Integer, nullable=False)  # 0=Female, 1=Male
    height = Column(Float, nullable=False)
    weight = Column(Float, nullable=False)
    bmi = Column(Float, Computed("weight / POWER(height / 100.0, 2)", persisted=True))
    sleep_hours = Column(Float, nullable=False)
    exercise_level = Column(Integer, nullable=False)
    smoking = Column(Boolean, default=False)
    alcohol = Column(Integer, default=0)
    family_history = Column(ARRAY(PG_INTEGER), default=[0, 0, 0, 0])
    phq9 = Column(ARRAY(PG_INTEGER), nullable=False)
    # Phase 2+ inputs (06-DISEASE-MODULES: BP→stroke/metabolic, waist→metabolic, diet→colorectal/anemia/liver)
    bp_systolic = Column(Float, nullable=True)
    bp_diastolic = Column(Float, nullable=True)
    waist_circumference = Column(Float, nullable=True)
    diet_quality = Column(String(20), nullable=True)  # poor | average | good
    created_at = Column(DateTime, default=datetime.utcnow)

    user = relationship("User", back_populates="profiles")
    member = relationship("Member", back_populates="profiles")
    predictions = relationship("PredictionResult", back_populates="profile", cascade="all, delete-orphan")
    reports = relationship("ReportLog", back_populates="profile", cascade="all, delete-orphan")
    screening_responses = relationship("ScreeningResponse", back_populates="profile", cascade="all, delete-orphan")

    __table_args__ = (
        CheckConstraint("age BETWEEN 18 AND 120", name="check_age"),
        CheckConstraint("sleep_hours BETWEEN 3.0 AND 12.0", name="check_sleep"),
        CheckConstraint("exercise_level BETWEEN 0 AND 4", name="check_exercise"),
        CheckConstraint("alcohol BETWEEN 0 AND 7", name="check_alcohol"),
        CheckConstraint("gender IN (0, 1)", name="check_gender"),
    )

    @property
    def computed_bmi(self):
        if self.height and self.weight:
            return self.weight / (self.height / 100.0) ** 2
        return None


class PredictionResult(Base):
    __tablename__ = "prediction_results"
    id = Column(Integer, primary_key=True, index=True)
    user_profile_id = Column(Integer, ForeignKey("user_profiles.id", ondelete="CASCADE"), nullable=False)
    diabetes_risk = Column(Float)
    heart_risk = Column(Float)
    hypertension_risk = Column(Float)
    obesity_risk = Column(Float)
    biological_age = Column(Float)
    longevity_score = Column(Float)
    depression_level = Column(String(20))
    depression_confidence = Column(Float)
    created_at = Column(DateTime, default=datetime.utcnow)

    profile = relationship("UserProfile", back_populates="predictions")
    shap_explanations = relationship("SHAPExplanation", back_populates="prediction", cascade="all, delete-orphan")
    # NOTE: multiple chat sessions per prediction (session-based storage) — uselist collection hai.
    chat_sessions = relationship("ChatSession", back_populates="prediction", cascade="all, delete-orphan")
    disease_risk_results = relationship("DiseaseRiskResult", back_populates="prediction", cascade="all, delete-orphan")

    __table_args__ = (
        Index("idx_prediction_results_user_profile_id", "user_profile_id"),
    )


class SHAPExplanation(Base):
    __tablename__ = "shap_explanations"
    id = Column(Integer, primary_key=True, index=True)
    prediction_id = Column(Integer, ForeignKey("prediction_results.id", ondelete="CASCADE"), nullable=False)
    disease = Column(String(50), nullable=False)
    feature_name = Column(String(100), nullable=False)
    shap_value = Column(Float, nullable=False)
    rank = Column(Integer, nullable=False)

    prediction = relationship("PredictionResult", back_populates="shap_explanations")


class DiseaseRiskResult(Base):
    """Normalized per-disease risk scores (04-DATA-MODEL §2) — 16 diseases tak scale karti hai."""
    __tablename__ = "disease_risk_results"
    id = Column(Integer, primary_key=True, index=True)
    prediction_id = Column(Integer, ForeignKey("prediction_results.id", ondelete="CASCADE"), nullable=False)
    disease_key = Column(String(50), nullable=False)  # DISEASE_REGISTRY key vocabulary
    category = Column(String(30), nullable=False)     # cardiovascular|metabolic|mental_wellness|lifestyle_linked|cancer_screening
    risk_percent = Column(Float, nullable=False)
    risk_label = Column(String(20), nullable=False)   # Low|Moderate|High|Very High
    confidence = Column(Float, nullable=True)
    created_at = Column(DateTime, default=datetime.utcnow)

    prediction = relationship("PredictionResult", back_populates="disease_risk_results")

    __table_args__ = (
        Index("idx_disease_risk_results_prediction_id", "prediction_id"),
        Index("idx_disease_risk_results_disease_key", "disease_key"),
        CheckConstraint("risk_percent BETWEEN 0.0 AND 100.0", name="check_risk_percent"),
    )


class ScreeningResponse(Base):
    """Extra Phase 2-5 screening answers per screener key (04-DATA-MODEL §2) — JSONB blob."""
    __tablename__ = "screening_responses"
    id = Column(Integer, primary_key=True, index=True)
    user_profile_id = Column(Integer, ForeignKey("user_profiles.id", ondelete="CASCADE"), nullable=False)
    screening_key = Column(String(50), nullable=False)  # gad7|sleep_apnea|pcos|anemia|burnout|thyroid|lung_cancer_exposure
    responses = Column(JSONB, default={})
    created_at = Column(DateTime, default=datetime.utcnow)

    profile = relationship("UserProfile", back_populates="screening_responses")

    __table_args__ = (
        Index("idx_screening_responses_user_profile_id", "user_profile_id"),
        Index("idx_screening_responses_key", "screening_key"),
    )


class AdminActionLog(Base):
    """Admin/manager action audit log (05-API-SPEC §7). GET /admin/actions isse padhta hai."""
    __tablename__ = "admin_action_log"
    id = Column(Integer, primary_key=True, index=True)
    admin_id = Column(Integer, ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    action = Column(String(50), nullable=False)  # retrain_models|create_user|update_role|delete_user|...
    target = Column(String(255), nullable=True)  # affected user email / model name
    details = Column(Text, nullable=True)
    created_at = Column(DateTime, default=datetime.utcnow)

    __table_args__ = (
        Index("idx_admin_action_log_admin_id", "admin_id"),
    )


class ChatSession(Base):
    __tablename__ = "chat_sessions"
    id = Column(Integer, primary_key=True, index=True)
    prediction_id = Column(Integer, ForeignKey("prediction_results.id", ondelete="CASCADE"), nullable=False)
    # Session-based storage: har chat "session" ka apna row. session_id client se aata hai
    # (frontend har chat-open pe naya UUID banata hai) — purane messages kabhi mix/display nahi hote.
    session_id = Column(String(64), unique=True, index=True, nullable=True)
    messages = Column(JSONB, default=[])
    system_prompt = Column(Text)
    created_at = Column(DateTime, default=datetime.utcnow)
    last_message_at = Column(DateTime, default=datetime.utcnow)

    prediction = relationship("PredictionResult", back_populates="chat_sessions")

    __table_args__ = (
        Index("idx_chat_sessions_prediction_id", "prediction_id"),
    )


class ReportLog(Base):
    __tablename__ = "report_log"
    id = Column(Integer, primary_key=True, index=True)
    user_profile_id = Column(Integer, ForeignKey("user_profiles.id", ondelete="CASCADE"), nullable=False)
    pdf_path = Column(String(512))
    generated_at = Column(DateTime, default=datetime.utcnow)
    file_size_kb = Column(Float)
    status = Column(String(20), default="pending")

    profile = relationship("UserProfile", back_populates="reports")


def get_db():
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


def _migrate_member_columns():
    """Existing DB mein nayi columns add karo (create_all existing tables ko alter nahi karta)."""
    inspector = inspect(engine)
    tables = inspector.get_table_names()
    if "members" in tables:
        member_cols = {c["name"] for c in inspector.get_columns("members")}
        if "date_of_birth" not in member_cols:
            with engine.begin() as conn:
                conn.execute(text(
                    "ALTER TABLE members ADD COLUMN date_of_birth VARCHAR(10)"
                ))
    if "user_profiles" not in tables:
        return
    existing = {c["name"] for c in inspector.get_columns("user_profiles")}
    with engine.begin() as conn:
        if "member_id" not in existing:
            conn.execute(text(
                "ALTER TABLE user_profiles ADD COLUMN member_id INTEGER "
                "REFERENCES members(id) ON DELETE CASCADE"
            ))
            conn.execute(text("CREATE INDEX IF NOT EXISTS ix_user_profiles_member_id "
                              "ON user_profiles (member_id)"))
        if "selected_diseases" not in existing:
            conn.execute(text(
                "ALTER TABLE user_profiles ADD COLUMN selected_diseases VARCHAR(50)[] "
                "NOT NULL DEFAULT '{}'"
            ))


def _backfill_legacy_members():
    """Purane assessments ko unke name ke hisaab se Member bana do (dropdown mein dikhein)."""
    from backend.app.quotas import default_selection, normalize_name
    from backend.app.models.database import Member

    db = SessionLocal()
    try:
        rows = db.query(UserProfile.id, UserProfile.user_id, UserProfile.name).all()
        if not rows:
            return
        # Sirf un rows ko migrate karo jin ka member_id abhi NULL hai
        pending = db.query(UserProfile).filter(UserProfile.member_id.is_(None)).all()
        if not pending:
            return

        members_by_key = {}
        for m in db.query(Member).all():
            members_by_key[(m.user_id, normalize_name(m.name))] = m

        defaults = default_selection()
        for profile in pending:
            key = (profile.user_id, normalize_name(profile.name))
            member = members_by_key.get(key)
            if member is None:
                member = Member(
                    user_id=profile.user_id,
                    name=" ".join(profile.name.strip().split()),
                    selected_diseases=defaults,
                )
                db.add(member)
                db.flush()
                members_by_key[key] = member
            profile.member_id = member.id
            if not profile.selected_diseases:
                profile.selected_diseases = defaults
        db.commit()
    finally:
        db.close()


def init_db():
    Base.metadata.create_all(bind=engine)
    _migrate_member_columns()
    _backfill_legacy_members()
