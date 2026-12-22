/** @type {import('tailwindcss').Config} */
export default {
  content: ["./index.html", "./src/**/*.{js,ts,jsx,tsx}"],
  theme: {
    extend: {
      colors: {
        ground: "var(--ground)", surface: "var(--surface)", wash: "var(--wash)", line: "var(--line)",
        ink: "rgb(16 25 30 / <alpha-value>)", muted: "var(--muted)", dim: "var(--dim)",
        pass: { DEFAULT: "var(--pass)", bg: "var(--pass-bg)" },
        review: { DEFAULT: "var(--review)", bg: "var(--review-bg)", dot: "var(--review-dot)" },
        reject: { DEFAULT: "var(--reject)", bg: "var(--reject-bg)" },
      },
      fontFamily: { sans: ["var(--font)"] },
      fontSize: { xs: ["13px", "18px"], sm: ["14px", "20px"], base: ["15px", "23px"], lg: ["18px", "27px"], xl: ["22px", "28px"] },
      borderRadius: { DEFAULT: "4px", md: "6px" },
    },
  },
  plugins: [],
};
