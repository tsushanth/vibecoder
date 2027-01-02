import { ImageResponse } from 'next/og';

// The share image for every page that does not name its own (1200x630, rendered once at build time).
export const alt = 'VibeBuild: describe an app, watch it build';
export const size = { width: 1200, height: 630 };
export const contentType = 'image/png';

export default function OpengraphImage() {
  return new ImageResponse(
    (
      <div
        style={{
          width: '100%',
          height: '100%',
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'space-between',
          padding: '72px 80px',
          background: 'linear-gradient(135deg, #0E1525 0%, #1C2333 55%, #2A2350 100%)',
          color: '#F5F9FC',
          fontFamily: 'sans-serif',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 20 }}>
          <div style={{ width: 64, height: 64, borderRadius: 16, background: '#6C63FF', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 40, fontWeight: 800 }}>V</div>
          <div style={{ fontSize: 40, fontWeight: 700 }}>VibeBuild</div>
        </div>
        <div style={{ display: 'flex', flexDirection: 'column' }}>
          <div style={{ fontSize: 88, fontWeight: 800, lineHeight: 1.02, letterSpacing: -2 }}>Describe an app.</div>
          <div style={{ fontSize: 88, fontWeight: 800, lineHeight: 1.02, letterSpacing: -2, color: '#FFB547' }}>Watch it build.</div>
        </div>
        <div style={{ display: 'flex', fontSize: 32, color: '#9DA2B0' }}>AI app builder - web and Android - vibebuild.cc</div>
      </div>
    ),
    size,
  );
}
