"use client";

/**
 * Replaces the root layout when the layout itself fails, so it carries its own
 * document and styles and cannot use the dictionaries: both languages, inline.
 */
export default function GlobalError({ retry }: { error: unknown; retry: () => void }) {
  return (
    <html lang="ru">
      <body
        style={{
          margin: 0,
          minHeight: "100dvh",
          display: "grid",
          placeItems: "center",
          fontFamily: "system-ui, sans-serif",
          color: "#0e1a2b",
          background: "#f2f4f7",
        }}
      >
        <title>SocialFlow</title>
        <main style={{ maxWidth: 420, padding: 24 }}>
          <h1 style={{ fontSize: 24, margin: "0 0 8px" }}>Не удалось показать страницу</h1>
          <p style={{ margin: "0 0 20px", color: "#36455a" }}>
            Something went wrong while loading this page. Try again; if it keeps happening, check the server logs.
          </p>
          <button
            type="button"
            onClick={() => retry()}
            style={{
              height: 40,
              padding: "0 16px",
              border: 0,
              borderRadius: 7,
              background: "#0e1a2b",
              color: "#fff",
              font: "inherit",
              fontWeight: 600,
              cursor: "pointer",
            }}
          >
            Обновить / Reload
          </button>
        </main>
      </body>
    </html>
  );
}
