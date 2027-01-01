// The button that takes the session of an offline view out of the workspace, in two steps, and what stands below it
// (session-workspace-removal::US-001).

import { Button } from "@aloong-planet/ui";
import { useEffect, useRef, useState } from "react";

export interface Removal {
  /** What the second step does, which is said before it is taken. */
  effect: string;
  /** Why the session cannot be removed now; null while it can. */
  kept: string | null;
  /** Removes the session, whose view goes then; rejects with why it could not. */
  onRemove: () => Promise<void>;
}

/** 移除, which the first click turns into 确认移除, and under the view's buttons what it does, why it cannot or why it failed. */
export function RemoveButton({ effect, kept, onRemove }: Removal) {
  const button = useRef<HTMLButtonElement>(null);
  const [step, setStep] = useState<"offered" | "asked" | "removing">("offered");
  const [failed, setFailed] = useState<string | null>(null);
  if (kept !== null && step === "asked") setStep("offered");
  if (kept !== null && failed !== null) setFailed(null);

  // It does not go by the button's focus, as WebKit gives a button that is clicked none.
  useEffect(() => {
    if (step !== "asked") return;
    const onPress = (event: PointerEvent) => {
      if (!(event.target instanceof Node && button.current?.contains(event.target))) setStep("offered");
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" || event.key === "Tab") setStep("offered");
    };
    document.addEventListener("pointerdown", onPress, true);
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("pointerdown", onPress, true);
      document.removeEventListener("keydown", onKey, true);
    };
  }, [step]);

  /** `clicks` is how many clicks in a row this one is the last of, of which only the first counts; 0 from the keyboard. */
  function choose(clicks: number) {
    if (clicks > 1) return;
    if (step === "offered") {
      setFailed(null);
      setStep("asked");
      return;
    }
    setStep("removing");
    onRemove().catch((error: unknown) => {
      setFailed(error instanceof Error ? error.message : String(error));
      setStep("offered");
    });
  }

  const asked = step !== "offered";
  return (
    <>
      <Button
        ref={button}
        className="swdesk-removebtn"
        variant={asked ? "danger" : "default"}
        size="sm"
        disabled={kept !== null || step === "removing"}
        onClick={(event) => choose(event.detail)}
        onKeyDown={(event) => {
          // A key held down is one press.
          if (event.repeat && (event.key === "Enter" || event.key === " ")) event.preventDefault();
        }}
      >
        {asked ? "确认移除" : "移除"}
      </Button>
      <p className="swdesk-removalnote" aria-live="polite">
        {kept ?? (asked ? effect : failed !== null && `移除失败：${failed}`)}
      </p>
    </>
  );
}
