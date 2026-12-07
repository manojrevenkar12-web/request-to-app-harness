import type { Claim } from "../../data/types";

export function Claims({ claims }: { claims: Claim[] }) {
  const held = claims.filter((c) => c.held).length;
  return (
    <section aria-labelledby="cl-title" className="block">
      <h2 id="cl-title">
        Claims: {held} of {claims.length} held
      </h2>
      <p className="muted">Written before the held-out run. The one that missed stays on the list.</p>
      <ul className="claims">
        {claims.map((c) => (
          <li key={c.id} className={c.held ? "claim claim--held" : "claim claim--missed"}>
            <span className="claim__mark">{c.held ? "Held" : "Missed"}</span>
            <span>{c.text}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}
