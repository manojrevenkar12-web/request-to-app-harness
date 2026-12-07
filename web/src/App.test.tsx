import { render, screen, fireEvent } from "@testing-library/react";
import App from "./App";
import report from "../public/data/report.json";

afterEach(() => vi.restoreAllMocks());

describe("console", () => {
  it("shows a loading state, then the build floor and the claims", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify(report)));
    render(<App />);
    expect(screen.getByRole("status")).toBeInTheDocument();
    expect(await screen.findByRole("group", { name: "Design" })).toBeInTheDocument();
    expect(screen.getByText(/Claims: 16 of 17 held/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "One agent" }));
    expect(screen.getByRole("button", { name: "One agent" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getAllByText(/Not accepted|Accepted/).length).toBeGreaterThan(0);
  });

  it("explains what to do when the results are missing", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("nope", { status: 404 }));
    render(<App />);
    expect(await screen.findByRole("alert")).toHaveTextContent(/returned 404/);
    expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
  });
});
