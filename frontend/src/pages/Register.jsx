import React, { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { register } from '../services/api';
import { FaHeart, FaEnvelope, FaLock, FaUser, FaCircleExclamation } from 'react-icons/fa6';

export default function Register() {
  const [form, setForm] = useState({ name: '', email: '', password: '', age: '', gender: '' });
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const { loginUser } = useAuth();
  const navigate = useNavigate();

  const update = (key, val) => setForm((prev) => ({ ...prev, [key]: val }));

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      const payload = {
        name: form.name,
        email: form.email,
        password: form.password,
        age: form.age ? parseInt(form.age) : undefined,
        gender: form.gender !== '' ? parseInt(form.gender) : undefined,
      };
      const res = await register(payload);
      loginUser(res.data.user, {
        access_token: res.data.access_token,
        refresh_token: res.data.refresh_token,
      });
      navigate('/');
    } catch (err) {
      setError(err.response?.data?.detail || 'Registration failed');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="h-full overflow-y-auto flex flex-col items-center justify-start auth-y">
      <div className="w-full max-w-md my-auto animate-slide-up">
        <div className="text-center mb-5">
          <div className="w-14 h-14 mx-auto rounded-2xl bg-gradient-to-br from-primary-500 to-primary-300 flex items-center justify-center mb-3 shadow-lg shadow-primary-500/25">
            <FaHeart className="text-white" size={28} />
          </div>
          <h1 className="display-title text-white">VitaLens</h1>
          <p className="text-page text-gray-400 mt-1.5">Start your health intelligence journey</p>
        </div>

        <div className="glass p-5 sm:p-7">
          <h2 className="card-title text-white mb-4">Create Account</h2>

          {error && (
            <div id="register-error" role="alert" className="flex items-center gap-2 bg-red-500/10 border border-red-500/20 rounded-xl p-3 mb-4 text-red-400 text-sm">
              <FaCircleExclamation size={16} />
              {error}
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-3">
            <div>
              <label htmlFor="reg-name" className="block text-sm font-medium text-gray-300 mb-1.5">Full Name</label>
              <div className="relative">
                <FaUser className="absolute left-3.5 top-1/2 -translate-y-1/2 text-gray-500" size={18} aria-hidden="true" />
                <input
                  id="reg-name"
                  type="text"
                  value={form.name}
                  onChange={(e) => update('name', e.target.value)}
                  className="input-field input-field--icon"
                  placeholder="John Doe"
                  aria-label="Full name"
                  aria-describedby={error ? 'register-error' : undefined}
                  required
                />
              </div>
            </div>

            <div>
              <label htmlFor="reg-email" className="block text-sm font-medium text-gray-300 mb-1.5">Email</label>
              <div className="relative">
                <FaEnvelope className="absolute left-3.5 top-1/2 -translate-y-1/2 text-gray-500" size={18} aria-hidden="true" />
                <input
                  id="reg-email"
                  type="email"
                  value={form.email}
                  onChange={(e) => update('email', e.target.value)}
                  className="input-field input-field--icon"
                  placeholder="you@example.com"
                  aria-label="Email"
                  aria-describedby={error ? 'register-error' : undefined}
                  required
                />
              </div>
            </div>

            <div>
              <label htmlFor="reg-password" className="block text-sm font-medium text-gray-300 mb-1.5">Password</label>
              <div className="relative">
                <FaLock className="absolute left-3.5 top-1/2 -translate-y-1/2 text-gray-500" size={18} aria-hidden="true" />
                <input
                  id="reg-password"
                  type="password"
                  value={form.password}
                  onChange={(e) => update('password', e.target.value)}
                  className="input-field input-field--icon"
                  placeholder="Min 8 characters"
                  aria-label="Password"
                  aria-describedby={error ? 'register-error' : undefined}
                  required
                  minLength={8}
                />
              </div>
            </div>

            <div className="grid grid-cols-1 xs:grid-cols-2 gap-3">
              <div>
                <label htmlFor="reg-age" className="block text-sm font-medium text-gray-300 mb-1.5">Age (optional)</label>
                <input
                  id="reg-age"
                  type="number"
                  value={form.age}
                  onChange={(e) => update('age', e.target.value)}
                  className="input-field"
                  placeholder="25"
                  aria-label="Age"
                  min="18"
                  max="120"
                />
              </div>
              <div>
                <label htmlFor="reg-gender" className="block text-sm font-medium text-gray-300 mb-1.5">Gender (optional)</label>
                <select
                  id="reg-gender"
                  value={form.gender}
                  onChange={(e) => update('gender', e.target.value)}
                  className="input-field"
                  aria-label="Gender"
                >
                  <option value="">Select</option>
                  <option value="0">Female</option>
                  <option value="1">Male</option>
                </select>
              </div>
            </div>

            <button
              type="submit"
              disabled={loading}
              className="btn-primary w-full flex items-center justify-center gap-2 disabled:opacity-50"
            >
              {loading ? (
                <div className="w-5 h-5 border-2 border-white/30 border-t-white rounded-full animate-spin" />
              ) : (
                'Create Account'
              )}
            </button>
          </form>

          <p className="text-center text-gray-400 text-sm mt-4">
            Already have an account?{' '}
            <Link to="/login" className="inline-flex items-center min-h-[44px] text-primary-300 hover:text-primary-200 font-medium">
              Sign In
            </Link>
          </p>
        </div>
      </div>
    </div>
  );
}
