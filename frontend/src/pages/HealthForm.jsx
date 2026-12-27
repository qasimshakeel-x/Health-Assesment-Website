import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { useMembers } from '../context/MemberContext';
import { submitPrediction, getDiseases, getScreeningQuestions, deleteMember } from '../services/api';
import { FaCircleExclamation, FaCircleInfo, FaCheck, FaMicroscope, FaSmoking, FaBanSmoking } from 'react-icons/fa6';
import AssessmentAssistant from '../components/AssessmentAssistant';

const PHQ9_QUESTIONS = [
  'Little interest or pleasure in doing things',
  'Feeling down, depressed, or hopeless',
  'Trouble falling or staying asleep, or sleeping too much',
  'Feeling tired or having little energy',
  'Poor appetite or overeating',
  'Feeling bad about yourself',
  'Trouble concentrating on things',
  'Moving or speaking slowly, or being fidgety',
  'Thoughts that you would be better off dead',
];

const PHQ9_LABELS = ['Not at all', 'Several days', 'More than half the days', 'Nearly every day'];

const FAMILY_HISTORY_LABELS = ['Diabetes', 'Heart Disease', 'Hypertension', 'Cancer'];

// Date of birth (YYYY-MM-DD) se aaj ki date ke hisaab se poori age (years).
function ageFromDob(dob) {
  if (!dob) return null;
  const [y, m, d] = dob.split('-').map(Number);
  if (!y || !m || !d) return null;
  const today = new Date();
  const birth = new Date(y, m - 1, d);
  if (Number.isNaN(birth.getTime())) return null;
  let age = today.getFullYear() - birth.getFullYear();
  const beforeBirthday =
    today.getMonth() < birth.getMonth() ||
    (today.getMonth() === birth.getMonth() && today.getDate() < birth.getDate());
  if (beforeBirthday) age -= 1;
  return age;
}

function dateYearsAgo(years) {
  const d = new Date();
  d.setFullYear(d.getFullYear() - years);
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${mm}-${dd}`;
}

function ScreeningQuestion({ catKey, q, value, onChange }) {
  if (q.type === 'number') {
    return (
      <div>
        <label className="block text-sm text-gray-300 mb-1" htmlFor={`${catKey}-${q.id}`}>
          {q.prompt}
        </label>
        <input
          id={`${catKey}-${q.id}`}
          type="number"
          min={q.min} max={q.max} step={q.step || 1}
          value={value ?? ''}
          onChange={(e) => onChange(e.target.value)}
          className="input-field"
          aria-label={q.prompt}
          required={q.required}
        />
      </div>
    );
  }
  // scale / yes_no / choice → option pills (PHQ-9 rows ke jaisa hi look)
  const options = q.options || [];
  return (
    <div className="glass-light p-4">
      <p className="text-sm text-gray-300 mb-3" id={`${catKey}-${q.id}-label`}>{q.prompt}</p>
      <div className="flex flex-wrap gap-2" role="radiogroup" aria-labelledby={`${catKey}-${q.id}-label`}>
        {options.map((opt) => (
          <label
            key={String(opt.value)}
            className={`flex items-center gap-2 px-3 sm:px-4 py-2.5 min-h-[44px] rounded-lg text-xs font-medium break-words cursor-pointer transition-all duration-200 ${
              value === opt.value
                ? 'bg-primary-500/20 border border-primary-500/40 text-primary-300'
                : 'bg-surface-50 border border-white/10 text-gray-400 hover:border-primary-500/30'
            }`}
          >
            <input
              type="radio"
              name={`${catKey}-${q.id}`}
              checked={value === opt.value}
              onChange={() => onChange(opt.value)}
              className="sr-only"
              aria-label={opt.label}
            />
            {opt.label}
          </label>
        ))}
      </div>
    </div>
  );
}

export default function HealthForm() {
  const { user } = useAuth();
  const {
    members, quota, selectableDiseases, selectedMemberId,
    setSelectedMemberId, refreshMembers, loading: membersLoading,
  } = useMembers();
  const navigate = useNavigate();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  // 'new' = naya naam add karna; otherwise existing member.id (string)
  const [memberChoice, setMemberChoice] = useState('');
  const [dob, setDob] = useState('');
  const [nameFocused, setNameFocused] = useState(false);
  const [selectedDiseases, setSelectedDiseases] = useState([]);
  // Disease options page khulte hi AUTO-OPEN rehte hain; ≥1 disease select karke
  // "Done" dabate hi band ho jate hain aur upar "Change / Remove diseases" button aata hai.
  const [editingDiseases, setEditingDiseases] = useState(true);
  const initialized = useRef(false);
  const [form, setForm] = useState({
    name: user?.name || '',
    age: '',
    gender: user?.gender != null ? String(user.gender) : '',
    height: '',
    weight: '',
    sleep_hours: 7,
    exercise_level: 2,
    smoking: false,
    alcohol: 0,
    family_history: [0, 0, 0, 0],
    phq9: [0, 0, 0, 0, 0, 0, 0, 0, 0],
    // WS-4: Phase 2-5 form inputs (06-DISEASE-MODULES) — BP→stroke/metabolic,
    // waist→IDF metabolic, diet→anemia/colorectal/liver. Optional hain → backend accept karega.
    bp_systolic: '',
    bp_diastolic: '',
    waist_circumference: '',
    diet_quality: '',
  });

  // WS-4 dynamic screening sections — koi question hardcode nahi (08-FRONTEND §3):
  // /diseases se requires_screening wale keys → /screenings/{key}/questions se render.
  const [screeningCatalogs, setScreeningCatalogs] = useState({});
  const [screeningAnswers, setScreeningAnswers] = useState({});

  useEffect(() => {
    let cancelled = false;
    async function loadScreeningCatalogs() {
      try {
        const disRes = await getDiseases();
        const needed = (disRes.data.diseases || []).filter(
          (d) => d.requires_screening && d.active !== false
        );
        const entries = await Promise.all(
          needed.map(async (d) => {
            try {
              const res = await getScreeningQuestions(d.screening_key);
              return [d.screening_key, res.data];
            } catch {
              return null; // screener fail hone pe form baaki se chalta rahe
            }
          })
        );
        if (cancelled) return;
        const cats = {};
        for (const entry of entries) if (entry) cats[entry[0]] = entry[1];
        setScreeningCatalogs(cats);
      } catch {
        // /diseases unavailable → base form hi render (backend down state)
      }
    }
    loadScreeningCatalogs();
    return () => {
      cancelled = true;
    };
  }, []);

  // Catalog load hone pe har screener ke liye answer slots init karo
  useEffect(() => {
    const init = {};
    for (const [key, cat] of Object.entries(screeningCatalogs)) {
      const vals = {};
      for (const q of cat.questions || []) {
        if (q.profile_field) continue; // profile field upar alag se render hota hai
        if (q.response_index != null) {
          if (!Array.isArray(vals[q.response_key])) vals[q.response_key] = [];
          vals[q.response_key][q.response_index] = null;
        } else {
          vals[q.response_key] = q.type === 'number' ? '' : null;
        }
      }
      init[key] = vals;
    }
    setScreeningAnswers(init);
  }, [screeningCatalogs]);

  const diseaseByKey = useMemo(
    () => Object.fromEntries(selectableDiseases.map((d) => [d.disease_key, d])),
    [selectableDiseases],
  );
  const allDiseaseKeys = useMemo(
    () => selectableDiseases.map((d) => d.disease_key),
    [selectableDiseases],
  );
  const ageNum = parseInt(form.age || '0', 10);

  // Registry inference gates (06-DISEASE-MODULES): UI disabled + backend bhi validate karta hai.
  const gateBlockReason = (d) => {
    if (!d) return 'Unavailable';
    if (d.min_age && ageNum < d.min_age) return `Age ${d.min_age}+ only`;
    if (d.requires_gender != null && form.gender !== '' &&
        String(form.gender) !== String(d.requires_gender)) {
      return d.requires_gender === 0 ? 'Female only' : 'Male only';
    }
    return '';
  };

  // DOB calendar se age auto calculate aur form.age sync.
  useEffect(() => {
    const age = ageFromDob(dob);
    setForm((prev) => ({ ...prev, age: age != null ? String(age) : '' }));
  }, [dob]);

  // Pehli load par saved names / disease checkboxes prefill karo (sirf ek baar).
  useEffect(() => {
    if (!selectableDiseases.length || membersLoading || initialized.current) return;
    initialized.current = true;
    const member = members.find((m) => m.id === selectedMemberId);
    if (member) {
      setMemberChoice(String(member.id));
      setForm((prev) => ({ ...prev, name: member.name }));
      setDob(member.date_of_birth || '');
      // Sirf saved selection prefill — sab diseases AUTO select nahi.
      setSelectedDiseases(member.selected_diseases || []);
    } else {
      setMemberChoice('new');
      setDob('');
      setSelectedDiseases([]);
    }
  }, [selectableDiseases, members, membersLoading, selectedMemberId, allDiseaseKeys]);

  // Age/gender badalne par ineligible diseases selection se automatically hat jayein.
  useEffect(() => {
    setSelectedDiseases((prev) => {
      const kept = prev.filter((k) => !gateBlockReason(diseaseByKey[k]));
      return kept.length === prev.length ? prev : kept;
    });
  }, [form.age, form.gender, diseaseByKey]);

  // Saved name apply karo: name, DOB/age, selected diseases sab load.
  const applyMember = (member) => {
    if (!member) return;
    setMemberChoice(String(member.id));
    setSelectedMemberId(member.id);
    setError('');
    setEditingDiseases(true);
    setForm((prev) => ({ ...prev, name: member.name }));
    setDob(member.date_of_birth || '');
    setSelectedDiseases(member.selected_diseases || []);
  };

  // Saved Names dropdown (Basic Info ke andar).
  const handleMemberChoice = (choice) => {
    setMemberChoice(choice);
    setError('');
    setEditingDiseases(true);
    if (choice === 'new') {
      setSelectedMemberId(null);
      setDob('');
      setSelectedDiseases([]);
      return;
    }
    const member = members.find((m) => String(m.id) === choice);
    if (member) applyMember(member);
  };

  // Full Name input: saved name se match ho to wo person select, warna naya person.
  const handleNameChange = (value) => {
    updateField('name', value);
    const key = value.trim().toLowerCase();
    const match = key ? members.find((m) => m.name.trim().toLowerCase() === key) : null;
    if (match) {
      if (String(match.id) !== memberChoice) applyMember(match);
    } else if (memberChoice !== 'new') {
      // Saved person ka naam badal kar naya naam likha → purane diseases/DOB clear.
      setMemberChoice('new');
      setSelectedMemberId(null);
      setDob('');
      setSelectedDiseases([]);
      setEditingDiseases(true);
    }
  };

  const toggleDisease = (key) => {
    setSelectedDiseases((prev) =>
      prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key],
    );
  };

  const removeDisease = (key) => {
    setSelectedDiseases((prev) => prev.filter((k) => k !== key));
  };

  // ≥1 disease select hone par hi options band karne ki ijazat — Done dabao.
  const confirmDiseases = () => {
    if (selectedDiseases.length === 0) return;
    setEditingDiseases(false);
  };

  // Naam delete karo (minimum 1 naam account par rehna zaroori hai — backend bhi enforce karta hai).
  const handleDeleteMember = async () => {
    const id = Number(memberChoice);
    const member = members.find((m) => m.id === id);
    if (!member || (quota && quota.members_added <= quota.min_members)) return;
    if (!window.confirm(`Delete "${member.name}" and its saved assessments?`)) return;
    setError('');
    try {
      await deleteMember(id);
      const next = await refreshMembers();
      const first = next?.members?.[0];
      setMemberChoice(first ? String(first.id) : 'new');
      setForm((prev) => ({ ...prev, name: first?.name || user?.name || '' }));
      setDob(first?.date_of_birth || '');
      setSelectedDiseases(first?.selected_diseases || []);
      setEditingDiseases(true);
    } catch (err) {
      setError(err.response?.data?.detail || 'Could not delete this name.');
    }
  };

  const selectedDiseaseSet = new Set(selectedDiseases);
  const diseaseChosen = selectedDiseases.length > 0;
  const showPhq9 = selectedDiseaseSet.has('depression');

  // Sirf selected diseases ke screening sections render karo (jo select hoga usi ka UI).
  // Gates: pcos sirf Female (requires_gender=0), colorectal/severe-screener sirf age>=min_age
  const visibleScreenings = Object.values(screeningCatalogs).filter((cat) => {
    if (cat.disease_key && !selectedDiseaseSet.has(cat.disease_key)) return false;
    const age = parseInt(form.age || '0', 10);
    if (cat.requires_gender != null && String(form.gender) !== String(cat.requires_gender)) return false;
    if (cat.min_age != null && age < cat.min_age) return false;
    return true;
  });

  // Height UI ft/in mein dikhta hai, andar form.height cm mein rehta hai (BMI/backend cm use karte hain).
  const [heightFt, setHeightFt] = useState('');
  const [heightIn, setHeightIn] = useState('');

  // form.height bahar se badle (assistant/auto-fill) to ft/in display sync karo.
  // Local typing pe display pehle se cm se match karta hai, is liye overwrite nahi hota.
  useEffect(() => {
    const cm = parseFloat(form.height);
    if (!Number.isFinite(cm)) return;
    const shownIn = (parseFloat(heightFt) || 0) * 12 + (parseFloat(heightIn) || 0);
    if (showedIn > 0 && Math.abs(shownIn * 2.54 - cm) < 0.6) return;
    const totalIn = cm / 2.54;
    let ft = Math.floor(totalIn / 12);
    let inch = Math.round(totalIn - ft * 12);
    if (inch === 12) { ft += 1; inch = 0; }
    setHeightFt(String(ft));
    setHeightIn(String(inch));
  }, [form.height]);

  const setHeightFromFeetInches = (ftValue, inValue) => {
    setHeightFt(ftValue);
    setHeightIn(inValue);
    const ft = parseFloat(ftValue);
    const inch = parseFloat(inValue);
    if (!Number.isFinite(ft) && !Number.isFinite(inch)) {
      updateField('height', '');
      return;
    }
    const cm = ((Number.isFinite(ft) ? ft : 0) * 12 + (Number.isFinite(inch) ? inch : 0)) * 2.54;
    updateField('height', cm > 0 ? cm.toFixed(1) : '');
  };

  // Waist UI inches (kapre ka size 28/30/32) mein dikhta hai, andar form.waist_circumference cm mein rehta hai.
  const [waistIn, setWaistIn] = useState('');

  // form.waist_circumference bahar se badle (assistant/auto-fill) to inches display sync karo.
  useEffect(() => {
    const cm = parseFloat(form.waist_circumference);
    if (!Number.isFinite(cm)) return;
    const inches = Math.round((cm / 2.54) * 10) / 10;
    if (Math.abs((parseFloat(waistIn) || 0) - inches) < 0.2) return;
    setWaistIn(String(inches));
  }, [form.waist_circumference]);

  const setWaistFromInches = (value) => {
    setWaistIn(value);
    const inches = parseFloat(value);
    updateField('waist_circumference', Number.isFinite(inches) && inches > 0 ? (inches * 2.54).toFixed(1) : '');
  };

  const bmi =
    form.height && form.weight
      ? (form.weight / (form.height / 100) ** 2).toFixed(1)
      : '—';

  const updateField = (key, value) => setForm((prev) => ({ ...prev, [key]: value }));

  const toggleFamilyHistory = (index) => {
    const updated = [...form.family_history];
    updated[index] = updated[index] ? 0 : 1;
    updateField('family_history', updated);
  };

  const updatePHQ9 = (index, value) => {
    const updated = [...form.phq9];
    updated[index] = parseInt(value);
    updateField('phq9', updated);
  };

  const setScreeningValue = (key, responseKey, index, value) => {
    setScreeningAnswers((prev) => {
      const next = { ...(prev[key] || {}) };
      if (index != null) {
        const arr = Array.isArray(next[responseKey]) ? [...next[responseKey]] : [];
        arr[index] = value;
        next[responseKey] = arr;
      } else {
        next[responseKey] = value;
      }
      return { ...prev, [key]: next };
    });
  };

  const getScreeningValue = (key, q) => {
    const vals = screeningAnswers[key] || {};
    return q.response_index != null
      ? (Array.isArray(vals[q.response_key]) ? vals[q.response_key][q.response_index] : null)
      : vals[q.response_key];
  };

  // Required screening questions check — backend engines missing answers pe skip kar dete
  // hain, par user ko pata chalna chahiye ke kaunsa screener adhoora hai.
  const validateScreenings = () => {
    for (const cat of visibleScreenings) {
      for (const q of cat.questions || []) {
        if (q.profile_field || !q.required) continue;
        const v = getScreeningValue(cat.screening_key, q);
        if (v === null || v === undefined || v === '') {
          return `${cat.label}: "${q.prompt}" is required`;
        }
      }
    }
    return '';
  };

  // screening_answers → POST /predict ka `screening_responses` object
  // (response_key + response_index se assemble; gad7 → answers[], burnout → exhaustion[])
  const buildScreeningResponses = () => {
    const out = {};
    for (const cat of visibleScreenings) {
      const payload = {};
      for (const q of cat.questions || []) {
        if (q.profile_field) continue; // diet_quality profile column se jata hai, yahan nahi
        const v = getScreeningValue(cat.screening_key, q);
        if (v === null || v === undefined || v === '') continue;
        if (q.response_index != null) {
          if (!Array.isArray(payload[q.response_key])) payload[q.response_key] = [];
          payload[q.response_key][q.response_index] = v;
        } else {
          payload[q.response_key] = q.type === 'number' ? Number(v) : v;
        }
      }
      if (Object.keys(payload).length) out[cat.screening_key] = payload;
    }
    return out;
  };

  const toOptionalNumber = (v) => (v === '' || v == null ? null : parseFloat(v));

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');
    if (!selectedDiseases.length) {
      setError('Select at least one disease to assess.');
      return;
    }
    const computedAge = ageFromDob(dob);
    if (!dob || computedAge == null) {
      setError('Select date of birth from the calendar.');
      return;
    }
    if (computedAge < 18 || computedAge > 120) {
      setError('Age must be 18 to 120. Check the date of birth.');
      return;
    }
    const screeningError = validateScreenings();
    if (screeningError) {
      setError(screeningError);
      return;
    }
    setLoading(true);
    try {
      const payload = {
        name: form.name.trim(),
        member_id: memberChoice && memberChoice !== 'new' ? Number(memberChoice) : null,
        selected_diseases: selectedDiseases,
        date_of_birth: dob,
        age: computedAge,
        gender: parseInt(form.gender),
        height: parseFloat(form.height),
        weight: parseFloat(form.weight),
        sleep_hours: form.sleep_hours,
        exercise_level: form.exercise_level,
        smoking: form.smoking,
        alcohol: form.alcohol,
        family_history: form.family_history,
        phq9: form.phq9,
        // WS-4 naye fields + sirf selected diseases ke screening answers
        bp_systolic: toOptionalNumber(form.bp_systolic),
        bp_diastolic: toOptionalNumber(form.bp_diastolic),
        waist_circumference: toOptionalNumber(form.waist_circumference),
        diet_quality: form.diet_quality || null,
        screening_responses: buildScreeningResponses(),
      };
      const res = await submitPrediction(payload);
      localStorage.setItem('latestPrediction', JSON.stringify(res.data));
      if (res.data.reminder?.message) {
        sessionStorage.setItem('vitalens_last_reminder', res.data.reminder.message);
      }
      await refreshMembers(res.data.member_id);
      if (res.data.member_id) setSelectedMemberId(res.data.member_id);
      navigate('/dashboard');
    } catch (err) {
      setError(err.response?.data?.detail || 'Failed to submit. Please check your inputs.');
    } finally {
      setLoading(false);
    }
  };

  const exercises = ['None', 'Light', 'Moderate', 'Active', 'Very Active'];

  // PHQ-9 questions ka shared JSX — screeners ke saath columns-flow wale card
  // mein aur fallback (koi screener visible na ho) dono mein isi se render.
  const phq9Questions = (
    <div className="space-y-3">
      {PHQ9_QUESTIONS.map((q, i) => (
        <div key={i} className="glass-light p-4">
          <p className="text-sm text-gray-300 mb-3">
            <span className="text-primary-300 font-medium">Q{i + 1}.</span> {q}
          </p>
          <div className="flex flex-wrap gap-2" role="radiogroup" aria-label={`PHQ-9 question ${i + 1}`}>
            {PHQ9_LABELS.map((label, val) => (
              <label
                key={val}
                className={`flex items-center gap-2 px-3 sm:px-4 py-2.5 min-h-[44px] rounded-lg text-xs font-medium break-words cursor-pointer transition-all duration-200 ${
                  form.phq9[i] === val
                    ? 'bg-primary-500/20 border border-primary-500/40 text-primary-300'
                    : 'bg-surface-50 border border-white/10 text-gray-400 hover:border-primary-500/30'
                }`}
              >
                <input
                  type="radio"
                  name={`phq9-${i}`}
                  value={val}
                  checked={form.phq9[i] === val}
                  onChange={() => updatePHQ9(i, val)}
                  className="sr-only"
                  aria-label={label}
                />
                {label}
              </label>
            ))}
          </div>
        </div>
      ))}
    </div>
  );

  return (
    <div className="page-top page-bottom max-w-6xl mx-auto">
      {/* Header */}
      <div className="text-center mb-6 sm:mb-8 animate-slide-up">
        <h1 className="page-title text-white mb-2">Health Assessment</h1>
        <p className="text-sm sm:text-base text-gray-400 break-words">Fill in your details for a comprehensive ML health analysis</p>
      </div>

      <form onSubmit={handleSubmit}>
        {/* Change / Remove button — Basic Information card ke UPAR, sirf tab
            appear hota hai jab diseases select ho kar options band ho gaye hon. */}
        {diseaseChosen && !editingDiseases && (
          <div className="glass p-4 mb-6 flex flex-wrap items-center justify-between gap-3 animate-slide-up">
            <div className="flex items-start gap-3 min-w-0">
              <span className="w-9 h-9 rounded-lg bg-primary-500/20 text-primary-300 flex items-center justify-center shrink-0" aria-hidden="true">
                <FaMicroscope size={18} />
              </span>
              <div className="min-w-0">
                <p className="text-sm font-semibold text-white">Diseases to Check</p>
                <p className="text-xs text-gray-500 break-words">
                  {selectedDiseases.length} selected · options hidden · change ya remove karne ke liye button dabao
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setEditingDiseases(true)}
              className="btn-primary text-sm px-4 sm:px-5 py-2.5 break-words"
            >
              Change / Remove diseases ({selectedDiseases.length} selected)
            </button>
          </div>
        )}

        {/* Step-by-step reveal: Basic Information (Person + limits merged) aur
            disease options page khulte hi auto-open; Done dabate hi options hat kar
            selected diseases + Lifestyle + baaki sections reveal ho jate hain. */}
        <div className="assessment-grid grid grid-cols-1 lg:grid-cols-2 gap-6 animate-slide-up">
          {/* ── Step 1: Basic Information (Person select + backend-fetched limits) ── */}
          <div className="glass p-4 sm:p-6 assessment-card">
            <div className="flex flex-wrap items-start justify-between gap-3 mb-4">
              <h2 className="text-lg font-semibold text-white flex items-center gap-2">
                <span className="w-7 h-7 rounded-lg bg-primary-500/20 text-primary-300 flex items-center justify-center text-sm font-bold" aria-hidden="true">1</span>
                Basic Information
              </h2>
              {quota && (
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span className={`px-3 py-1.5 rounded-lg border break-words max-w-full ${
                    quota.checkups_remaining === 0
                      ? 'bg-red-500/10 border-red-500/30 text-red-400'
                      : 'bg-white/5 border-white/10 text-gray-300'
                  }`}>
                    Checkups ({quota.period_month}): {quota.checkups_used} / {quota.max_checkups_per_month} used · {quota.checkups_remaining} remaining
                  </span>
                  <button
                    type="button"
                    onClick={() => refreshMembers()}
                    className="text-primary-300 hover:text-primary-200 min-h-[44px] px-2"
                  >
                    Refresh limit
                  </button>
                </div>
              )}
            </div>
            {quota && quota.checkups_remaining <= 0 && (
              <p role="alert" className="mb-4 text-xs text-red-400 break-words">
                Monthly checkup limit reached ({quota.checkups_used}/{quota.max_checkups_per_month}). Counter resets on the 1st of next month.
              </p>
            )}

            {/* Select Person — Basic Information ke andar merge */}
            <div className="glass-light p-4 mb-4">
              <div className="flex flex-wrap items-start justify-between gap-2 mb-3">
                <div>
                  <h3 className="text-sm font-semibold text-white">Select Person</h3>
                  <p className="text-xs text-gray-500 mt-0.5">
                    Har naam ke saath uski selected diseases aur assessment history save hoti hai.
                  </p>
                </div>
                {quota && (
                  <span className={`px-2.5 py-1 rounded-lg border text-xs ${
                    quota.members_remaining === 0
                      ? 'bg-yellow-500/10 border-yellow-500/30 text-yellow-400'
                      : 'bg-primary-500/10 border-primary-500/25 text-primary-300'
                  }`}>
                    Names: {quota.members_added} of {quota.max_members} added · {quota.members_remaining} remaining
                  </span>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-2 sm:gap-3">
                <select
                  id="hf-member"
                  value={memberChoice}
                  onChange={(e) => handleMemberChoice(e.target.value)}
                  className="input-field flex-1 min-w-0 sm:min-w-[200px]"
                >
                  {members.map((m) => (
                    <option key={m.id} value={String(m.id)}>
                      {m.name} — {m.checkups_used} checkup{m.checkups_used === 1 ? '' : 's'}
                    </option>
                  ))}
                  <option
                    value="new"
                    disabled={quota ? quota.members_remaining <= 0 : false}
                  >
                    + Add new name {quota ? `(${quota.members_remaining} remaining)` : ''}
                  </option>
                </select>
                {quota && quota.members_added > quota.min_members &&
                  memberChoice !== 'new' && memberChoice !== '' && (
                    <button
                      type="button"
                      onClick={handleDeleteMember}
                      className="text-xs text-red-400 hover:text-red-300 underline underline-offset-2 min-h-[44px] px-1"
                    >
                      Remove name
                    </button>
                  )}
              </div>
              {memberChoice === 'new' && (
                <p className="text-xs text-gray-500 mt-2">
                  Neeche Full Name likho — saved naam likhte hi uska data auto load ho jayega.
                </p>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="relative">
                <label htmlFor="hf-name" className="block text-sm text-gray-300 mb-1">Full Name</label>
                <input
                  id="hf-name" type="text" value={form.name}
                  onChange={(e) => handleNameChange(e.target.value)}
                  onFocus={() => setNameFocused(true)}
                  onBlur={() => setNameFocused(false)}
                  className="input-field" aria-label="Full name"
                  aria-describedby={error ? 'health-error' : undefined}
                  autoComplete="off" required
                />
                {nameFocused && members.length > 0 && (
                  <div className="absolute z-30 left-0 right-0 mt-1 glass-light max-h-40 overflow-auto">
                    {members.map((m) => (
                      <button
                        key={m.id} type="button"
                        onMouseDown={(e) => {
                          e.preventDefault();
                          applyMember(m);
                          setNameFocused(false);
                        }}
                        className="w-full text-left px-3 py-2.5 min-h-[44px] text-xs text-gray-300 hover:bg-primary-500/10 break-words"
                      >
                        {m.name}{m.date_of_birth ? ` · DOB ${m.date_of_birth}` : ''}
                      </button>
                    ))}
                  </div>
                )}
              </div>
              <div>
                <label htmlFor="hf-dob" className="block text-sm text-gray-300 mb-1">Date of Birth</label>
                <input
                  id="hf-dob" type="date" value={dob}
                  onChange={(e) => setDob(e.target.value)}
                  className="input-field" aria-label="Date of birth"
                  min={dateYearsAgo(120)} max={dateYearsAgo(18)} required
                />
                <p className="text-xs text-gray-500 mt-1">
                  Calculated age: <strong className="text-primary-300">{form.age || '—'}</strong> years (18–120)
                </p>
              </div>
              <div>
                <label htmlFor="hf-gender" className="block text-sm text-gray-300 mb-1">Gender</label>
                <select id="hf-gender" value={form.gender} onChange={(e) => updateField('gender', e.target.value)} className="input-field" aria-label="Gender" required>
                  <option value="">Select</option>
                  <option value="0">Female</option>
                  <option value="1">Male</option>
                </select>
              </div>
              <div className="grid grid-cols-1 xs:grid-cols-2 gap-3">
                <div>
                  <label htmlFor="hf-height-ft" className="block text-sm text-gray-300 mb-1">Height (ft / in)</label>
                  <div className="flex items-center gap-2">
                    <input id="hf-height-ft" type="number" inputMode="decimal" value={heightFt} onChange={(e) => setHeightFromFeetInches(e.target.value, heightIn)} className="input-field" aria-label="Height in feet" placeholder="ft" min="3" max="8" step="1" required />
                    <span className="text-gray-500 text-sm shrink-0">ft</span>
                    <input id="hf-height-in" type="number" inputMode="decimal" value={heightIn} onChange={(e) => setHeightFromFeetInches(heightFt, e.target.value)} className="input-field" aria-label="Height in inches" placeholder="in" min="0" max="11" step="1" />
                    <span className="text-gray-500 text-sm shrink-0">in</span>
                  </div>
                </div>
                <div>
                  <label htmlFor="hf-weight" className="block text-sm text-gray-300 mb-1">Weight (kg)</label>
                  <input id="hf-weight" type="number" value={form.weight} onChange={(e) => updateField('weight', e.target.value)} className="input-field" aria-label="Weight in kilograms" min="20" max="300" step="0.1" required />
                </div>
              </div>
              <div className="sm:col-span-2">
                <div className="glass-light p-3 flex items-center gap-3">
                  <FaCircleInfo className="text-primary-300 shrink-0" size={18} />
                  <span className="text-sm text-gray-300">
                    Calculated BMI: <strong className="text-white">{bmi}</strong>
                    {bmi !== '—' && (
                      <span className="ml-2 text-gray-500">
                        ({parseFloat(bmi) < 18.5 ? 'Underweight' : parseFloat(bmi) < 25 ? 'Normal' : parseFloat(bmi) < 30 ? 'Overweight' : 'Obese'})
                      </span>
                    )}
                  </span>
                </div>
              </div>
            </div>
          </div>

          {/* ── Step 2: Lifestyle ki jagah Disease selection (sirf user ke button se) ── */}
          {editingDiseases ? (
            <div className="glass p-4 sm:p-6 assessment-card">
              <div className="flex flex-wrap items-start justify-between gap-2 sm:gap-3 mb-4">
                <div className="min-w-0">
                  <h2 className="text-lg font-semibold text-white flex items-center gap-2">
                    <span className="w-7 h-7 rounded-lg bg-primary-500/20 text-primary-300 flex items-center justify-center text-sm font-bold shrink-0" aria-hidden="true">2</span>
                    Select Diseases to Check
                  </h2>
                  <p className="text-xs text-gray-500 mt-1">
                    Koi disease auto-selected nahi — jo tick karo, usi ke questions aayenge.
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2 sm:gap-3 text-xs">
                  <span className="text-gray-400 whitespace-nowrap">
                    <strong className="text-primary-300">{selectedDiseases.length}</strong> / {selectableDiseases.length} selected
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedDiseases(allDiseaseKeys.filter((k) => !gateBlockReason(diseaseByKey[k])));
                    }}
                    className="text-primary-300 hover:text-primary-200 min-h-[44px] px-2"
                  >
                    Select all
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedDiseases([]);
                      setEditingDiseases(true);
                    }}
                    className="text-gray-400 hover:text-white min-h-[44px] px-2"
                  >
                    Clear
                  </button>
                </div>
              </div>
              {/* Mobile (<640px): full-width single-column rows (native iOS/Android
                  checklist pattern, 44px+ tap target). Tablet: 2 cols. Laptop/desktop: 3 cols. */}
              <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-2.5" role="group" aria-label="Disease checkboxes">
                {selectableDiseases.map((d) => {
                  const reason = gateBlockReason(d);
                  const checked = selectedDiseaseSet.has(d.disease_key);
                  return (
                    <label
                      key={d.disease_key}
                      title={reason || d.label}
                      className={`flex items-start gap-2.5 min-h-[48px] p-3 rounded-xl text-xs sm:text-sm transition-all border break-words ${
                        reason
                          ? 'bg-surface-50/40 border-white/5 text-gray-600 cursor-not-allowed'
                          : checked
                            ? 'bg-primary-500/15 border-primary-500/40 text-white cursor-pointer'
                            : 'bg-surface-50 border-white/10 text-gray-400 hover:border-primary-500/30 cursor-pointer'
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={!!reason}
                        onChange={() => toggleDisease(d.disease_key)}
                        className="mt-0.5 accent-primary-500 shrink-0 w-4 h-4"
                      />
                      <span className="leading-snug min-w-0">
                        <span className="block font-medium">{d.label}</span>
                        {reason && <span className="block text-[11px] sm:text-[10px] text-yellow-500/80 mt-0.5">{reason}</span>}
                      </span>
                    </label>
                  );
                })}
              </div>
              {selectedDiseases.length === 0 ? (
                <p className="text-xs text-yellow-400 mt-3">Select at least one disease to continue.</p>
              ) : (
                <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
                  <p className="text-xs text-gray-500 min-w-0 flex-1 max-h-24 overflow-y-auto break-words">
                    Selected: <span className="text-primary-300">{selectedDiseases.map((k) => diseaseByKey[k]?.label || k).join(', ')}</span>
                  </p>
                  <button
                    type="button"
                    onClick={confirmDiseases}
                    className="btn-primary text-sm px-4 py-2 w-full sm:w-auto"
                  >
                    Done — hide options ({selectedDiseases.length} selected)
                  </button>
                </div>
              )}
            </div>
          ) : diseaseChosen ? (
            <div className="glass p-4 sm:p-6 assessment-card">
              <div className="flex flex-wrap items-start justify-between gap-2 mb-4">
                <h2 className="text-lg font-semibold text-white flex items-center gap-2">
                  <span className="w-7 h-7 rounded-lg bg-primary-500/20 text-primary-300 flex items-center justify-center text-sm font-bold">2</span>
                  Lifestyle
                </h2>
              </div>
            <div className="space-y-5">
              {/* Sleep */}
              <div>
                <label htmlFor="hf-sleep" className="block text-sm text-gray-300 mb-2">
                  Sleep Hours: <strong className="text-primary-300">{form.sleep_hours}h</strong>
                </label>
                <div className="slider-row">
                  <input
                    id="hf-sleep"
                    type="range" min="3" max="12" step="0.5"
                    value={form.sleep_hours}
                    onChange={(e) => updateField('sleep_hours', parseFloat(e.target.value))}
                    className="w-full"
                    aria-label="Sleep hours per night"
                    aria-valuetext={`${form.sleep_hours} hours`}
                  />
                </div>
                <div className="flex justify-between text-xs text-gray-600 mt-1"><span>3h</span><span>12h</span></div>
              </div>

              {/* Exercise */}
              <div>
                <label htmlFor="hf-exercise" className="block text-sm text-gray-300 mb-2">
                  Exercise Level: <strong className="text-primary-300">{exercises[form.exercise_level]}</strong>
                </label>
                <div className="slider-row">
                  <input
                    id="hf-exercise"
                    type="range" min="0" max="4" step="1"
                    value={form.exercise_level}
                    onChange={(e) => updateField('exercise_level', parseInt(e.target.value))}
                    className="w-full"
                    aria-label="Exercise level"
                    aria-valuetext={exercises[form.exercise_level]}
                  />
                </div>
                <div className="flex flex-wrap justify-between gap-x-3 gap-y-1 text-xs text-gray-600 mt-1">
                  {exercises.map((e) => <span key={e}>{e}</span>)}
                </div>
              </div>

              {/* Smoking + Alcohol */}
              <div className="grid grid-cols-1 xs:grid-cols-2 gap-4">
                <div>
                  <label className="block text-sm text-gray-300 mb-2" id="hf-smoking-label">Smoking</label>
                  <button
                    type="button"
                    onClick={() => updateField('smoking', !form.smoking)}
                    aria-pressed={form.smoking}
                    aria-labelledby="hf-smoking-label"
                    className={`w-full py-3 rounded-xl font-medium transition-all duration-200 ${
                      form.smoking
                        ? 'bg-red-500/20 border border-red-500/40 text-red-300'
                        : 'bg-surface-50 border border-white/10 text-gray-400 hover:border-primary-500/40'
                    }`}
                  >
                    <span className="inline-flex items-center justify-center gap-2">
                      {form.smoking ? <FaSmoking size={16} aria-hidden="true" /> : <FaBanSmoking size={16} aria-hidden="true" />}
                      {form.smoking ? 'Smoker' : 'Non-Smoker'}
                    </span>
                  </button>
                </div>
                <div>
                  <label htmlFor="hf-alcohol" className="block text-sm text-gray-300 mb-2">
                    Alcohol: <strong className="text-primary-300">{form.alcohol}/wk</strong>
                  </label>
                  <div className="slider-row">
                    <input
                      id="hf-alcohol"
                      type="range" min="0" max="7" step="1"
                      value={form.alcohol}
                      onChange={(e) => updateField('alcohol', parseInt(e.target.value))}
                      className="w-full"
                      aria-label="Alcohol drinks per week"
                      aria-valuetext={`${form.alcohol} drinks per week`}
                    />
                  </div>
                  <div className="flex justify-between text-xs text-gray-600 mt-1"><span>0</span><span>7</span></div>
                </div>
              </div>
            </div>
          </div>
          ) : null}

          {/* ── Selected diseases: chips + remove + dobara options kholne ka button ── */}
          {diseaseChosen && !editingDiseases && (
            <div className="glass p-4 lg:col-span-2">
              <div className="flex flex-wrap items-center justify-between gap-3 mb-3">
                <h3 className="text-sm font-semibold text-white">
                  Selected Diseases <span className="text-primary-300">({selectedDiseases.length})</span>
                </h3>
                <span className="text-xs text-gray-500">Upar wale button se change / remove karo</span>
              </div>
              <div className="flex flex-wrap gap-2">
                {selectedDiseases.map((key) => (
                  <span
                    key={key}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs bg-primary-500/15 border border-primary-500/30 text-primary-200"
                  >
                    {diseaseByKey[key]?.label || key}
                    <button
                      type="button"
                      onClick={() => removeDisease(key)}
                      aria-label={`Remove ${diseaseByKey[key]?.label || key}`}
                      className="text-primary-300 hover:text-white leading-none"
                    >
                      ×
                    </button>
                  </span>
                ))}
              </div>
            </div>
          )}

          {/* ── Baaki sections sirf tab reveal jab ek disease select ho ── */}
          {diseaseChosen && (
          <>
          {/* ── Section: Family History ── */}
          <div className="glass p-4 sm:p-6 assessment-card">
            <h2 className="text-lg font-semibold text-white mb-4 flex items-center gap-2">
              <span className="w-7 h-7 rounded-lg bg-primary-500/20 text-primary-300 flex items-center justify-center text-sm font-bold shrink-0">3</span>
              Family History
            </h2>
            <div className="grid grid-cols-1 xs:grid-cols-2 gap-3">
              {FAMILY_HISTORY_LABELS.map((label, i) => (
                <button
                  key={label}
                  type="button"
                  onClick={() => toggleFamilyHistory(i)}
                  aria-pressed={!!form.family_history[i]}
                  aria-label={`Family history of ${label}`}
                  className={`p-3 min-h-[44px] rounded-xl text-xs sm:text-sm font-medium break-words transition-all duration-200 ${
                    form.family_history[i]
                      ? 'bg-red-500/20 border border-red-500/40 text-red-300'
                      : 'bg-surface-50 border border-white/10 text-gray-400 hover:border-primary-500/40'
                  }`}
                >
                  <span className="inline-flex items-center gap-1.5">
                    {form.family_history[i] && <FaCheck className="shrink-0" size={13} aria-hidden="true" />}
                    {label}
                  </span>
                </button>
              ))}
            </div>
          </div>

          {/* ── Section: Body Measurements & Vitals (WS-4) ── */}
          <div className="glass p-4 sm:p-6 assessment-card">
            <h2 className="text-lg font-semibold text-white mb-4 flex items-center gap-2">
              <span className="w-7 h-7 rounded-lg bg-primary-500/20 text-primary-300 flex items-center justify-center text-sm font-bold shrink-0">4</span>
              Body Measurements &amp; Vitals
            </h2>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-sm text-gray-300 mb-1" htmlFor="bp_systolic">
                  Blood Pressure — Systolic (mmHg)
                </label>
                <input
                  id="bp_systolic" type="number" min="50" max="250"
                  value={form.bp_systolic}
                  onChange={(e) => updateField('bp_systolic', e.target.value)}
                  className="input-field" placeholder="e.g. 120"
                />
              </div>
              <div>
                <label className="block text-sm text-gray-300 mb-1" htmlFor="bp_diastolic">
                  Blood Pressure — Diastolic (mmHg)
                </label>
                <input
                  id="bp_diastolic" type="number" min="30" max="150"
                  value={form.bp_diastolic}
                  onChange={(e) => updateField('bp_diastolic', e.target.value)}
                  className="input-field" placeholder="e.g. 80"
                />
              </div>
              <div>
                <label className="block text-sm text-gray-300 mb-1" htmlFor="waist_circumference">
                  Waist (inches) — trouser size
                </label>
                <input
                  id="waist_circumference" type="number" inputMode="decimal" min="20" max="60" step="0.5"
                  value={waistIn}
                  onChange={(e) => setWaistFromInches(e.target.value)}
                  className="input-field" placeholder="e.g. 32"
                />
                <p className="text-xs text-gray-600 mt-1">
                  {form.waist_circumference ? `≈ ${form.waist_circumference} cm` : 'Aap ka kapre ka size likhein, jaise 28, 30, 32'}
                </p>
              </div>
              <div>
                <label className="block text-sm text-gray-300 mb-2">Diet Quality</label>
                <div className="grid grid-cols-3 gap-2">
                  {['poor', 'average', 'good'].map((d) => (
                    <button
                      key={d}
                      type="button"
                      onClick={() => updateField('diet_quality', d)}
                      aria-pressed={form.diet_quality === d}
                      aria-label={`Diet quality ${d}`}
                      className={`py-3 min-h-[44px] rounded-xl text-xs sm:text-sm font-medium capitalize break-words transition-all ${
                        form.diet_quality === d
                          ? 'bg-primary-500/20 border border-primary-500/40 text-primary-300'
                          : 'bg-surface-50 border border-white/10 text-gray-400 hover:border-primary-500/30'
                      }`}
                    >
                      {d}
                    </button>
                  ))}
                </div>
              </div>
            </div>
            <p className="text-xs text-gray-600 mt-3">
              Optional — BP feeds Stroke &amp; Metabolic Syndrome, waist feeds Metabolic Syndrome,
              diet quality feeds Anemia / Colorectal / Liver.
            </p>
          </div>

          {/* ── Section 7: Selected diseases ke screening sections (+ PHQ-9 agar select ho) ──
              Dynamic: /diseases → /screenings/{key}/questions. Jo disease tick nahi hua,
              uska section render hi nahi hota aur uske answers save bhi nahi hote. */}
          {showPhq9 || visibleScreenings.length > 0 ? (
            <div className="glass p-4 sm:p-6 lg:col-span-2">
              <h2 className="text-lg font-semibold text-white mb-2 flex items-center gap-2">
                <span className="w-7 h-7 rounded-lg bg-primary-500/20 text-primary-300 flex items-center justify-center text-sm font-bold shrink-0">5</span>
                Selected Disease Screenings
              </h2>
              <p className="text-sm text-gray-500 mb-4">
                Questions only for your selected diseases — {selectedDiseases.length} check{selectedDiseases.length === 1 ? '' : 's'} selected.
              </p>
              {/* Grid (multi-column nahi) — PHQ-9 jaisa lambaa card desktop par
                  column balance na bigaade, aur hover transform clip na ho. */}
              <div className="assessment-grid grid grid-cols-1 lg:grid-cols-2 items-start gap-6">
                {showPhq9 && (
                  <div className="glass-light p-4 assessment-card">
                    <h3 className="text-base font-semibold text-white mb-1">Mental Health Screening (PHQ-9)</h3>
                    <p className="text-xs text-gray-500 mb-3">
                      Over the last 2 weeks, how often have you been bothered by:
                    </p>
                    {phq9Questions}
                  </div>
                )}
                {visibleScreenings.map((cat) => (
                  <div key={cat.screening_key} className="glass-light p-4 assessment-card">
                    <h3 className="text-sm font-semibold text-primary-300 mb-1">{cat.label}</h3>
                    {cat.instructions && (
                      <p className="text-xs text-gray-500 mb-3">{cat.instructions}</p>
                    )}
                    <div className="space-y-3">
                      {(cat.questions || [])
                        .filter((q) => !q.profile_field)
                        .map((q) => (
                          <ScreeningQuestion
                            key={q.id}
                            catKey={cat.screening_key}
                            q={q}
                            value={getScreeningValue(cat.screening_key, q)}
                            onChange={(v) =>
                              setScreeningValue(cat.screening_key, q.response_key, q.response_index, v)
                            }
                          />
                        ))}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ) : (
            <div className="glass-light p-4 text-sm text-gray-400 lg:col-span-2">
              No extra screening questions for your selected diseases. Core details above are enough to run the analysis.
            </div>
          )}

          {/* Privacy Notice */}
          <div className="glass-light p-4 flex items-start gap-3 lg:col-span-2">
            <FaCircleInfo className="text-primary-300 shrink-0 mt-0.5" size={18} />
            <p className="text-xs text-gray-400">
              <strong className="text-gray-300">Privacy Notice:</strong> Your health data is processed locally through our ML pipeline and stored securely.
              It is never shared with third parties. This tool provides ML-based risk estimates and does <strong className="text-gray-300">not</strong> constitute medical diagnosis.
            </p>
          </div>
          </>
          )}
        </div>

        {/* ── Submit bar: sirf tab jab disease select ho ── */}
        {diseaseChosen && (
        <div className="mt-6">
          <div className="glass p-3 shadow-2xl">
            {error && (
              <div id="health-error" role="alert" className="flex items-center gap-2 bg-red-500/10 border border-red-500/20 rounded-xl p-3 mb-3 text-red-400 text-sm">
                <FaCircleExclamation size={16} className="shrink-0" />
                {error}
              </div>
            )}
            <button
              type="submit"
              disabled={loading || (quota ? quota.checkups_remaining <= 0 : false)}
              aria-describedby={error ? 'health-error' : undefined}
              className="btn-primary w-full text-lg py-4 flex items-center justify-center gap-2 disabled:opacity-50"
            >
              {loading ? (
                <>
                  <div className="w-5 h-5 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                  Running Health Analysis...
                </>
              ) : (
                <span className="inline-flex items-center justify-center gap-2">
                  <FaMicroscope size={18} aria-hidden="true" />
                  Run Health Analysis
                </span>
              )}
            </button>
          </div>
        </div>
        )}
      </form>

      {/* Floating Form Helper — fixed FAB, scroll ke saath ek hi jagah.
          Backend proxy (/intake/chat) se LLM; API key sirf server .env mein */}
      <AssessmentAssistant
        form={form}
        updateField={updateField}
        visibleScreenings={visibleScreenings}
        screeningAnswers={screeningAnswers}
        setScreeningValue={setScreeningValue}
        phq9Questions={PHQ9_QUESTIONS}
      />
    </div>
  );
}
