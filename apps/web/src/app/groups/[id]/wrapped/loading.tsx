/** Shown while the ledger and the AI put the story together (the AI gives up after six seconds). */
export default function Loading() {
  return (
    <p role="status" className="card text-sm text-stone-500">
      Putting your story together…
    </p>
  );
}
