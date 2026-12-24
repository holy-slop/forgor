/**
 * Explicit control over the requests a memory store or server serves: hold the matching ones
 * until `release()` (to observe optimistic state while a write is in flight) and fail the next
 * one that matches. `beforeRequest` plugs into the store's seam. `Match` says which requests;
 * the default is a predicate over the request, and omitting it matches every request.
 */
export class RequestGate<Req, Match = (req: Req) => boolean> {
  private held: { match: Match | undefined; promise: Promise<void>; open: () => void } | null = null;
  private failures: { match: Match | undefined; error: Error }[] = [];

  constructor(
    private readonly matches: (match: Match, req: Req) => boolean = (match, req) =>
      (match as unknown as (req: Req) => boolean)(req)
  ) {}

  private test(match: Match | undefined, req: Req) {
    return match === undefined || this.matches(match, req);
  }

  /** Holds the matching requests (default: all) until `release()`. A second hold is ignored. */
  hold(match?: Match): void {
    if (this.held) return;
    let open = () => {};
    const promise = new Promise<void>((resolve) => (open = resolve));
    this.held = { match, promise, open };
  }

  release(): void {
    const held = this.held;
    this.held = null;
    held?.open();
  }

  /** Fails the next request that matches, once, with `error`. */
  fail(match: Match | undefined, error: Error): void {
    this.failures.push({ match, error });
  }

  readonly beforeRequest = async (req: Req): Promise<void> => {
    const held = this.held;
    if (held && this.test(held.match, req)) await held.promise;
    const index = this.failures.findIndex((f) => this.test(f.match, req));
    if (index >= 0) throw this.failures.splice(index, 1)[0].error;
  };
}
