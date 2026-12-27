export type FrameMessage = { text: string; tone: "good" | "bad"; /** For a screen reader only, after the text. */ spoken?: string };

/**
 * What just happened, or what went wrong and has no better place: at the top of the left half, or the top of a phone,
 * where it stays in sight while the page scrolls. It lies over the page, so nothing moves to make room, and a press goes
 * through it. The quiet region is always there, so a screen reader is already listening when words come.
 */
export function Message({ message }: { message: FrameMessage | null }) {
  const words = (
    <p className={`rounded-xl px-4 py-2.5 font-semibold shadow-[0_4px_16px_rgba(0,0,0,.16)] ${message?.tone === "bad" ? "bg-(--card) text-(--owes)" : "bg-(--text) text-(--bg)"}`}>{message?.text}{message?.spoken && <span className="sr-only"> {message.spoken}</span>}</p>
  );
  const place = "flex justify-center pr-[68px] pl-[84px] wide:pr-7 wide:pl-[116px]"; // beside "Kitty", and your account on a phone
  return (
    <div className="pointer-events-none sticky top-2 z-20 h-0 wide:col-start-1 wide:row-start-1 wide:mt-2">
      <div role="status" className={place}>
        {message?.tone === "good" && words}
      </div>
      {message?.tone === "bad" && (
        <div role="alert" className={place}>
          {words}
        </div>
      )}
    </div>
  );
}
