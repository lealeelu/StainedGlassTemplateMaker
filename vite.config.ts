import { defineConfig } from 'vite';

// GitHub Pages serves the site from /StainedGlassTemplateMaker/, not the root.
// `npm run dev` keeps the root so local links stay simple; `npm run preview` matches Pages.
export default defineConfig(({ command, isPreview }) => ({
  base: command === 'build' || isPreview ? '/StainedGlassTemplateMaker/' : '/',
}));
