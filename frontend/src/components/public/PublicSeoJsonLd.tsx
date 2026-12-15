export default function PublicSeoJsonLd({ payload }: { payload: Record<string, unknown> }) {
  const safeJson = JSON.stringify(payload).replace(/</g, "\\u003c");
  return (
    <script
      type="application/ld+json"
      dangerouslySetInnerHTML={{ __html: safeJson }}
    />
  );
}
