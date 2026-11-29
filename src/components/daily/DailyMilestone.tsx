"use client";

import { useEffect, useState } from "react";
import { motion } from "framer-motion";
import { FlapBoard } from "@/components/brand/FlapBoard";
import { milestoneHeadline } from "@/lib/daily/service";
import { StageBackground, BulbRow } from "./DailyShared";

interface Props {
  threshold: number;
  streak: number;
  avgAccuracy: number;
  onContinue: () => void;
}

const MILESTONE_SUBHEAD: Record<number, string> = {
  7:   "A full week without missing a single one. You're consistent.",
  30:  "Thirty consecutive days. That's not a habit, that's a discipline.",
  50:  "Fifty days. You're in genuinely rare company now.",
  100: "A hundred days straight. This is exceptional. Truly.",
  365: "Three hundred and sixty-five days. One entire year. We didn't think this was possible.",
};

export function DailyMilestone({ threshold, streak, avgAccuracy, onContinue }: Props) {
  const [fired, setFired] = useState(false);

  useEffect(() => {
    const t = setTimeout(() => setFired(true), 300);
    return () => clearTimeout(t);
  }, []);

  const headline = milestoneHeadline(threshold);
  const subhead = MILESTONE_SUBHEAD[threshold] ?? `${threshold} days in a row.`;

  return (
    <div className="relative w-full h-full overflow-hidden text-night-ink">
      <StageBackground />


      {/* Center content */}
      <div className="absolute inset-0 z-[5] flex flex-col items-center justify-center px-5 md:px-[60px] py-12 md:py-20 text-center overflow-y-auto">
        {/* The milestone number flips in on the flap clock while the
            string lights run one chase. */}
        <motion.div className="mb-8 flex flex-col items-center gap-5"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ duration: 0.2 }}
        >
          <BulbRow count={14} />
          <div className="rounded-[6px] p-[6px]" style={{ background: "var(--flap-recess)" }}>
            <FlapBoard text={fired ? String(threshold) : "0".repeat(String(threshold).length)} size="xxl" label={`${threshold} days`} />
          </div>
        </motion.div>

        {/* Milestone label */}
        <motion.div
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.4, delay: 0.4 }}
          className="px-3 py-1 rounded-[3px] mb-5 text-sm font-bold text-night-ink"
          style={{ background: "var(--night-surface)" }}
        >
          {threshold} day milestone
        </motion.div>

        {/* Headline */}
        <motion.h1
          initial={{ opacity: 0, y: 16 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.5, delay: 0.5, ease: [0.22, 1, 0.36, 1] }}
          className="display m-0 mb-[18px] leading-[0.95] tracking-[-0.03em] text-night-ink max-w-[14ch]"
          style={{
            fontSize: "clamp(40px, 11vw, 96px)",
          }}
        >
          {headline}
        </motion.h1>

        {/* Subhead */}
        <motion.p
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.4, delay: 0.7 }}
          className="text-md leading-[1.55] text-paper-80 max-w-[42ch] m-0 mb-9"
        >
          {subhead}
        </motion.p>

        {/* Stats strip */}
        <motion.div
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.4, delay: 0.9 }}
          className="flex gap-px rounded-[10px] overflow-hidden mb-9" style={{ background: "var(--night-hairline)" }}
        >
          {[
            { label: "Streak", value: String(streak), sub: "days", tone: "var(--night-ink)" },
            { label: "Avg accuracy", value: `${avgAccuracy}%`, tone: "var(--night-ink)" },
          ].map((m, i) => (
            <div
              key={i}
              className="py-[18px] px-9 text-center"
              style={{ background: "var(--night-surface)" }}
            >
              <div className="eyebrow text-paper-40 mb-2 text-xs">
                {m.label}
              </div>
              <div className="display tnum text-3xl leading-none tracking-[-0.025em]" style={{ color: m.tone }}>
                {m.value}
              </div>
              {m.sub && (
                <div className="text-paper-40 text-sm mt-1">
                  {m.sub}
                </div>
              )}
            </div>
          ))}
        </motion.div>

        {/* CTA */}
        <motion.button
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ duration: 0.3, delay: 1.1 }}
          className="btn btn-night-primary w-full sm:w-auto max-w-[360px] px-8"
          onClick={onContinue}
        >
          See full stats →
        </motion.button>
      </div>
    </div>
  );
}
