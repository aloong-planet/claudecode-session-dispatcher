// When the window reads a task board (session-workspace-task-board::US-005/AC-07; ADR-0014): as it begins to follow the board,
// and once for all that asked for a read since the last one began. A read waits while cards of the last one are in
// flight in the drawer, so that the drawer plays the board's reads in the order they were made.

export class BoardReads {
  private readonly read: () => Promise<void>;
  private wanted = true;
  private reading = false;
  private held = false;
  private stopped = false;

  /** `read` reads the board and hands on what it found; it does not reject. */
  constructor(read: () => Promise<void>) {
    this.read = read;
  }

  /** Makes the first read. */
  start(): void {
    this.pump();
  }

  /**
   * One more read, after the one under way and after the cards in flight land: for a message for the board, and as the
   * drawer starts to show it.
   */
  ask(): void {
    this.wanted = true;
    this.pump();
  }

  /** Cards are in flight: no read starts until `release`. */
  hold(): void {
    this.held = true;
  }

  /** The cards have landed. */
  release(): void {
    this.held = false;
    this.pump();
  }

  /** The board is followed no more: no read starts any more. */
  stop(): void {
    this.stopped = true;
  }

  private pump(): void {
    if (this.stopped || this.reading || this.held || !this.wanted) return;
    this.wanted = false;
    this.reading = true;
    void this.read().finally(() => {
      this.reading = false;
      this.pump();
    });
  }
}
