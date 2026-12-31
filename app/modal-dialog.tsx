"use client";

import { useEffect, useRef, type ComponentProps, type MouseEvent } from "react";

export function closeDialog(event: MouseEvent<HTMLButtonElement>) {
  event.currentTarget.closest("dialog")?.close();
}

export function ModalDialog({ onClose, ...props }: ComponentProps<"dialog">) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => { dialog.current?.showModal(); }, []);
  return <dialog {...props} ref={dialog} onClose={event => {
    // A support dialog may be portalled from another open dialog.
    event.stopPropagation();
    onClose?.(event);
  }} onClick={event => {
    if (event.target !== event.currentTarget) return;
    const { left, right, top, bottom } = event.currentTarget.getBoundingClientRect();
    if (event.clientX < left || event.clientX > right || event.clientY < top || event.clientY > bottom) {
      event.currentTarget.close();
    }
  }} />;
}
