"use client";

import { useAnimate } from "framer-motion";
import { useEffect, useRef } from "react";

/** Framer Motion only for row status changes: a short highlight when a row's status changes. */
export function MotionRow({ status, id, children }: { status: string; id: string; children: React.ReactNode }) {
  const [scope, animate] = useAnimate<HTMLTableRowElement>();
  const prev = useRef(status);
  useEffect(() => {
    if (prev.current !== status && scope.current) {
      void animate(scope.current, { backgroundColor: ["rgba(212,243,74,0.16)", "rgba(212,243,74,0)"] }, { duration: 1.2 });
    }
    prev.current = status;
  }, [status, animate, scope]);
  return (
    <tr ref={scope} id={id} className="row">
      {children}
    </tr>
  );
}
