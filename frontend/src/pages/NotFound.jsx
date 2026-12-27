import React from 'react';
import { Link } from 'react-router-dom';
import { FaCompass } from 'react-icons/fa6';

export default function NotFound() {
  return (
    <div className="page-top page-bottom min-h-dvh flex flex-col items-center justify-start">
      <div className="text-center animate-slide-up my-auto">
        <FaCompass size={44} className="mx-auto mb-4 text-primary-300" />
        <h1 className="display-title text-white mb-2">404</h1>
        <p className="text-page text-gray-400 mb-6">This page could not be found.</p>
        <Link to="/" className="btn-primary inline-block">Back to Assessment</Link>
      </div>
    </div>
  );
}
