// Shape of the generated sample data. Status fields hold status keys from the
// configuration; week fields hold indexes into Dataset.weeks.

import type { BlockerNeeds } from './types';

export type Week = { index: number; start: string; end: string };

export type Person = { id: string; name: string; team: string; isLead: boolean; capacityHours: number };

export type Outcome = 'pending' | 'achieved' | 'missed' | 'dropped';

/** One week's promise. auto: why the app created it (its words come from label records); postponed: this week's answer was "postpone". */
export type Commitment = { week: number; outcome: Outcome; confidence: string; reason: string; auto?: 'postponed' | 'carried' | 'reopened' | 'no_answer'; postponed?: boolean;
  /** postponed before its week began: never that week's promise, so the week's figures and kept/missed counts leave it out */
  ahead?: boolean;
  /** postponed by a move before its week was over: what it was before, so moving it back takes the postponement back */
  before?: { status: string; targetWeek: number } };

export type Task = {
  id: string;
  title: string;
  ownerId: string;
  status: string;
  dueDate: string;
  /** the day it was ticked done (none for tasks done before this was recorded) */
  doneOn?: string;
  effortHours: number;
  blockedSince: string | null;
  proof?: string | null;
  /** values of fields defined in the configuration (hours planned, hours taken, any added field) */
  values?: Record<string, number | string>;
};

export type Evidence = { label: string; url: string; week: number };

export type Micro = {
  id: string;
  projectId: string;
  /** the activity row and week it was planned in */
  activityId?: string;
  deliverableId: string;
  title: string;
  doneMeans: string;
  ownerId: string;
  weight: number;
  status: string;
  targetWeek: number;
  confidence: string;
  commitments: Commitment[];
  achievedWeek: number | null;
  /** its place among its workstream's micro achievements once someone re-orders them (none = by week, then name) */
  order?: number;
  /** the day it was added (none = sample data); a draft for next week added after the update day waits for its week */
  addedOn?: string;
  evidence: Evidence | null;
  tasks: Task[];
  /** values of fields defined in the configuration */
  values?: Record<string, number | string>;
  /** opened again after being done: the week it was finished and the day it was reopened */
  reopened?: { week: number; on: string; tasks: number };
};

export type Deliverable = {
  id: string;
  projectId: string;
  /** the activity row it is marked on */
  activityId?: string;
  title: string;
  ownerId: string;
  status: string;
  weight: number;
  startDate: string;
  baseline: string;
  deliveredOn: string | null;
  micros: Micro[];
  /** its planned date, kept when it is moved after its dates were fixed; lateness is counted from it */
  agreedDate?: string;
  /** the day it was drawn (none = drawn at project start, already fixed) */
  drawnOn?: string;
  /** links to what was delivered (pasted links or dropped files) */
  links?: { label: string; url: string }[];
  /** values of fields defined in the configuration */
  values?: Record<string, number | string>;
};

export type Blocker = {
  id: string;
  projectId: string;
  itemId: string;
  description: string;
  /** who must act: drives "waiting on you" */
  needsRole: BlockerNeeds;
  needs: string;
  raisedBy: string;
  openedOn: string;
  resolvedOn: string | null;
  /** set when the blocker was raised automatically from a stuck task */
  fromTask: string | null;
};

/** Something drawn on the project timeline: a phase band, an activity bar, or an admin-added level. Weeks are indexes into Dataset.weeks. */
export type PlanItem = {
  id: string;
  level: string;
  name: string;
  start: number | null;
  end: number | null;
  parentId?: string;
  /** "starts after": this item waits for that one */
  after?: string;
  /** a phase's colour (a key in the phase colour list); none = by its order among the phases */
  color?: string;
  /** planned dates: they follow the bar until they are fixed (see Settings), then stay put; lateness is counted from them */
  plannedStart?: number;
  plannedEnd?: number;
  /** the day its bar was drawn (none = drawn at project start, already fixed) */
  drawnOn?: string;
};

/** agreed: no longer used (there is no agree step); kept so saved data still reads. */
export type Plan = { items: PlanItem[]; agreed: boolean };

export type Member = { personId: string; role: string; planned: Record<number, number>; actual: Record<number, number> };

export type Checkin = { submitted: boolean; summary: string; confidenceNext: string };

export type Project = {
  /** worked examples the app added to this project (ids), once: removing or dropping one never brings it back */
  examples?: string[];
  id: string;
  name: string;
  client: string;
  type: string;
  portfolio: string;
  /** values of admin-added fields, by field key */
  custom: Record<string, string>;
  /** this project's own required / optional / not used choices, where they differ from the default */
  fieldRules?: Record<string, import('./types').FieldOverride>;
  leadId: string;
  status: string;
  startWeek: number;
  endWeek: number;
  startDate: string;
  endDate: string;
  members: Member[];
  deliverables: Deliverable[];
  plan: Plan;
  /** template roles not yet filled by a person */
  openSeats?: string[];
  /** standing bucket for tasks that serve no micro achievement */
  unplanned: Task[];
  blockers: Blocker[];
  checkins: Record<number, Checkin>;
};

export type Note = {
  id: string;
  targetId: string;
  projectId: string;
  author: string;
  body: string;
  at: string;
  followUp: { assignee: string; done: boolean } | null;
};

export type Dataset = {
  today: string;
  current: number;
  /** latest week whose check-in is due (this week once the check-in day has passed) */
  checkinWeek: number;
  weeks: Week[];
  people: Person[];
  projects: Project[];
  /** this week's note per portfolio key (proposed feature) */
  portfolioNotes: Map<string, string>;
  /** sample comments with follow-ups from last week's review */
  seedNotes: Note[];
  person: Map<string, Person>;
  project: Map<string, Project>;
  deliverable: Map<string, Deliverable>;
  micro: Map<string, Micro>;
  task: Map<string, { task: Task; micro: Micro }>;
};
