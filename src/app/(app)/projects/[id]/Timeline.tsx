"use client";
// Timeline tab: the micro achievement tracker's per-project plan, on this project's own tasks.
//   Phases (bands) > Workstreams (bars) > Deliverables (diamonds) > Micro achievements (one week each) > Tasks.
// The screen is the tracker's own (./timeline), run on this project's saved plan.
import { useCallback, useEffect, useRef, useState } from "react";
import { useGet } from "@/components/api";
import { LoadFailed, Skeleton } from "@/components/ui";
import type { PlanData } from "@/lib/timeline/calendar";
import { TimelineStore, useStore } from "./timeline/store";
import { PlanGrid, useOutline } from "./timeline/plan";
import { DrillPanel } from "./timeline/drill";
import { NotInPlan } from "./timeline/waiting";
import "./timeline/timeline.css";

export function Timeline({ projectId, tick, onOpenTask, onChanged }: { projectId: string; tick: number; onOpenTask: (id: string) => void; onChanged?: () => void }) {
  const g = useGet<PlanData>(`/api/projects/${projectId}/plan`, { keepPrevious: true });
  const { reload } = g;
  const [data, setData] = useState<PlanData | null>(null);
  useEffect(() => { if (g.data) setData(g.data); }, [g.data]); // eslint-disable-line react-hooks/set-state-in-effect -- a fresh answer from the server replaces the screen's copy
  // The task sheet and the other views change tasks too: draw again when they do.
  const first = useRef(true);
  useEffect(() => { if (first.current) { first.current = false; return; } reload(); }, [tick, reload]);
  const set = useCallback((d: PlanData) => setData(d), []);
  if (!data || data.project.id !== projectId) return g.error ? <LoadFailed onRetry={reload} /> : <Skeleton rows={6} />;
  return (
    <TimelineStore data={data} setData={set} reload={reload} openTask={onOpenTask} onChanged={onChanged}>
      <div className="tlx">
        <Plan projectId={projectId} />
        <DrillPanel />
        <Notice />
      </div>
    </TimelineStore>
  );
}

function Plan({ projectId }: { projectId: string }) {
  const [outline, setOutline] = useOutline(projectId);
  return (
    <>
      {/* One card: the plan, and right under it the project's tasks not in the plan yet. */}
      <div className="card"><div className="cardbody">
        <PlanGrid projectId={projectId} outline={outline} setOutline={setOutline} />
        <NotInPlan projectId={projectId} />
      </div></div>
    </>
  );
}

/** Why something did not change (a drag held at its limit, a change the server refused): said once at the bottom. */
function Notice() {
  const { lastEdit } = useStore();
  const [shown, setShown] = useState<string | null>(null);
  useEffect(() => {
    if (!lastEdit?.plain) return;
    setShown(lastEdit.label); // eslint-disable-line react-hooks/set-state-in-effect -- each new notice shows once
    const id = setTimeout(() => setShown(null), 8000);
    return () => clearTimeout(id);
  }, [lastEdit]);
  return shown ? <div className="toast plain" role="status" onMouseDown={() => setShown(null)}>{shown}</div> : null;
}
