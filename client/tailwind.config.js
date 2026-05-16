/** @type {import('tailwindcss').Config} */
module.exports = {
  content: [
    "./src/**/*.{js,jsx,ts,tsx}",
  ],
  safelist: [
    { pattern: /(bg|text)-(green|yellow|red)-(500|600)/ },
  ],
  theme: {
    extend: {},
  },
  plugins: [],
}
