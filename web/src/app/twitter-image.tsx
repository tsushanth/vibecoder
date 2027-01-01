import OpengraphImage from './opengraph-image';

// Same picture for X/Twitter cards as for Open Graph.
export const alt = 'VibeBuild: describe an app, watch it build';
export const size = { width: 1200, height: 630 };
export const contentType = 'image/png';

export default function TwitterImage() {
  return OpengraphImage();
}
