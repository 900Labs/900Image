/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{svelte,js,ts}'],
  darkMode: 'class',
  theme: {
    extend: {
      colors: {
        surface: {
          DEFAULT: '#1e1e2e',
          light: '#2a2a3c',
          lighter: '#363648',
          dark: '#181825',
        },
        accent: {
          DEFAULT: '#89b4fa',
          hover: '#74a0f0',
        },
      },
    },
  },
  plugins: [],
}
