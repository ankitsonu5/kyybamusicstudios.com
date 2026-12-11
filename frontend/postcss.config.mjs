// Tailwind CSS is used only by the admin panel (app/admin/admin.css). The site's
// own stylesheets contain no Tailwind directives and pass through unchanged.
const config = {
  plugins: {
    "@tailwindcss/postcss": {},
  },
};

export default config;
