/** @type {import('tailwindcss').Config} */
export default {
  content: [
    "./index.html",
    "./src/**/*.{js,ts,jsx,tsx}",
  ],
  theme: {
    extend: {
      screens: {
        xxs: '320px',
        xs: '360px',
      },
      colors: {
        primary: {
          50: '#f0fdf4',
          100: '#dcfce7',
          200: '#bbf7d0',
          300: '#81C784',
          400: '#66BB6A',
          500: '#2E7D32',
          600: '#256427',
          700: '#1B5E20',
          800: '#1a4f1c',
          900: '#0d2e0f',
        },
        surface: {
          50: 'rgba(255,255,255,0.05)',
          100: 'rgba(255,255,255,0.10)',
          200: 'rgba(255,255,255,0.15)',
        }
      },
      fontFamily: {
        sans: ['Manrope', 'Inter', 'system-ui', 'sans-serif'],
        display: ['"Plus Jakarta Sans"', 'Manrope', 'system-ui', 'sans-serif'],
      },
      borderRadius: {
        card: 'var(--radius-card)',
        control: 'var(--radius-control)',
      },
      backdropBlur: {
        xs: '2px',
      }
    },
  },
  plugins: [],
}
