// Shape of the one configuration object. Screens read only from this; the
// code knows roles and categories (what a thing does), never names (what it is called).

/** What a level does. Names, order and wording are configuration. */
export type LevelRole = 'portfolio' | 'project' | 'phase' | 'activity' | 'deliverable' | 'commitment' | 'task' | 'custom';

/** How a level is drawn on the project timeline. */
export type LevelShape = 'none' | 'band' | 'bar' | 'marker' | 'week_item' | 'checklist';

export type LevelDef = {
  key: string;
  role: LevelRole;
  name: string;
  plural: string;
  showOnCeo: boolean;
  /** one-line meaning, shown in the key, Settings and About */
  description: string;
  /** how long one item of this level lasts, in plain words */
  lasts: string;
  /** the name of the shape it is drawn with, in plain words */
  shapeName: string;
  /** an item lasts exactly one planning period (week); it cannot be stretched. Changeable only by the Super admin. */
  onePeriod?: boolean;
  /** how it is drawn on the timeline */
  shape: LevelShape;
  /** key of the level it sits inside on the timeline ('' = directly in the project) */
  parent: string;
};

/**
 * Where a fact about a row appears: at a glance (printed under the name), on pointing (in the hover sentence),
 * on opening (behind a button or in the panel), or off.
 */
export type FactLayer = 'glance' | 'hover' | 'open' | 'off';
export type RowFactDef = { key: string; label: string; layer: FactLayer; /** the layers this fact can be put at */ layers: FactLayer[] };
export type RowFactsDef = {
  level: 'portfolio' | 'project' | 'phase' | 'workstream' | 'deliverable' | 'micro' | 'task';
  /** where these facts are printed, when it is not obvious from the level's name (e.g. a deliverable's chart label) */
  where?: string;
  /** most facts printed at a glance; the rest move to the hover sentence */
  maxGlance: number;
  /** in priority order: the first present glance facts win */
  facts: RowFactDef[];
};

/** What a status means to the calculations. */
export type StatusCategory = 'draft' | 'planned' | 'active' | 'review' | 'blocked' | 'paused' | 'done' | 'missed' | 'carried' | 'dropped' | 'archived';

export type StatusDef = {
  key: string;
  name: string;
  category: StatusCategory;
  color: string;
  description: string;
  /** a status with a special meaning: 'reopened' = was done, opened again because work was added */
  special?: 'reopened';
};

export type HealthKey = 'red' | 'nodata' | 'amber' | 'green';
export type HealthBand = { key: HealthKey; name: string; color: string; rank: number };

export type Comparator = 'gt' | 'gte' | 'lt' | 'lte';

/** kind = which calculator runs; everything else is editable. */
export type SignalKind =
  | 'hit_rate' | 'deliverable_slip' | 'carry_overs' | 'blocker_age' | 'low_confidence' | 'missed_checkins'
  | 'no_tasks' | 'overdue_tasks' | 'stuck_tasks' | 'unplanned_share';

export type SignalDef = {
  key: string;
  kind: SignalKind;
  name: string;
  description: string;
  op: Comparator;
  amber: number;
  red: number;
  unit: string;
  enabled: boolean;
  weight: number;
  /** how it is measured; {placeholders} are filled with the row's own figures */
  method: string;
  /** half-sentence for the one-line status reason */
  phrase: string;
  /** closed weeks pooled into the value, where the kind uses a window */
  windowWeeks?: number;
  /** highest level this signal can raise; a forward-looking signal caps at amber */
  maxLevel?: 'amber' | 'red';
  /** ratio signals: below this many items the value shows as "x of y" with no colour */
  minSample?: number;
};

export type ProfileDef = {
  name: string;
  share: number;
  hit: number;
  lowConf: number;
  blockers: number;
  missCheckin: number;
  unplanned: [number, number];
  stuckTasks: number;
};

export type BlockerNeeds = 'ceo' | 'manager' | 'client' | 'lead';

/** A measure that is not a warning sign; it prints its own explanation. */
export type MeasureDef = { key: string; name: string; meaning: string; method: string; planField?: string; actualField?: string };

export type ConfidenceDef = { key: string; name: string; isLow: boolean };

export type ColumnDef = { key: string; label: string; visible: boolean };

export type GroupingDef = { key: string; label: string; field: 'portfolio' | 'client' | 'lead' | 'type' | 'none' | `custom:${string}` };

/** A field an admin adds to a level. */
/** One fixed sample project. weeksIn: weeks from its start to the projectsAsOf week. */
export type SampleProjectDef = { name: string; client: string; template: string; profile: string; weeksIn: number; seeds?: number[] };

export type FieldRule = 'required' | 'optional' | 'unused';
/** When a field is asked: as the item is added, when it is marked done, or when it is marked not done. */
export type FieldMoment = 'add' | 'done' | 'not_done';
export type FieldDef = {
  key: string;
  /** a level's role, or a level's key for an admin-added level */
  level: LevelRole | (string & {});
  label: string;
  type: 'choice' | 'text' | 'hours' | 'person' | 'link';
  /** quiet prompt on a row where the value is missing, e.g. "+ hours" */
  addText?: string;
  options: string[];
  /** required: the step does not finish without it; optional: asked once, can be skipped; unused: not shown anywhere */
  rule?: FieldRule;
  ask?: FieldMoment;
  /** only the Super admin may change it on a project */
  locked?: boolean;
  /** always required and cannot be changed (an item's name, a micro achievement's week) */
  fixed?: boolean;
  /** where a built-in field is kept on the item; other fields are kept in the item's values */
  builtin?: 'name' | 'week' | 'owner' | 'proof' | 'reason' | 'links';
  /** short form on a narrow row, e.g. "{n} h" */
  showShort?: string;
  /** the moments this field may be asked at (defaults to add and done) */
  moments?: FieldMoment[];
  /** the question asked at its moment */
  question?: string;
  /** how a value is printed on a row; {n} is the value */
  show?: string;
  /** a value typed at the end of the add line, e.g. "4h"; a regular expression with one number group */
  suffix?: string;
  /** an example of typing it on the add line */
  example?: string;
  /** one-tap answer that copies another field's value, e.g. "{n} h, as planned" */
  sameAs?: string;
  sameAsText?: string;
};

/** A project's own choices for its fields, where they differ from the default. */
export type FieldOverride = { rule?: FieldRule; ask?: FieldMoment };

/** Top work level: a group of projects owned by a manager. Seed records, editable. */
export type PortfolioDef = { key: string; name: string; manager: string };

/** Who is looking. scope 'all' sees everything; 'owned_portfolios' sees the portfolios they manage. */
export type ViewerScope = 'all' | 'owned_portfolios' | 'own_projects' | 'my_tasks';
export type Landing = 'overview' | 'portfolio_home' | 'pm_home' | 'my_work';

/** Who is looking: what they can see, where they land, and how senior the role is. */
/** readOnly: sees its scope but changes nothing. */
export type ViewerRoleDef = { key: string; name: string; scope: ViewerScope; landing: Landing; rank: number; readOnly?: boolean };

/** Main navigation entries and which roles see them. */
export type NavDef = { key: string; label: string; href: string; roles: string[] };

/** Plain phrases the search box understands as filters. */
export type SearchPhraseDef = { phrase: string; filter: 'late' | 'waiting_on_me' | 'overbooked' | 'no_update' | 'off_track' | 'at_risk' | 'spare_time'; label: string };

export type ReviewSectionKind = 'missed' | 'carried' | 'low_confidence' | 'new_blockers' | 'no_update' | 'achieved';
export type ReviewSectionDef = { key: string; kind: ReviewSectionKind; label: string; description: string; enabled: boolean };

export type TemplateDef = {
  key: string;
  name: string;
  durationWeeks: number;
  roles: string[];
  /** sample data only: name endings for generated projects */
  sampleNames: string[];
  phases: { name: string; startWeek: number; endWeek: number }[];
  deliverables: { title: string; activity: string; startWeek: number; dueWeek: number; micro: { title: string; doneMeans: string; weight: number }[] }[];
};

export type PlaceholderDef = { key: string; question: string; placeholder: string };

export type Config = {
  version: number;
  labels: Record<string, string>;
  levels: LevelDef[];
  statuses: Record<LevelRole, StatusDef[]>;
  confidence: ConfidenceDef[];
  health: {
    bands: HealthBand[];
    method: 'worst' | 'weighted';
    /** weighted method: share of signal weight at amber/red that tips the project */
    weightedAmberAt: number;
    weightedRedAt: number;
    /** a missing latest check-in shows as "no update" instead of a colour */
    missingCheckinIsNoData: boolean;
  };
  signals: SignalDef[];
  measures: MeasureDef[];
  sizing: { carryFlagAt: number; newBlockerDays: number; stuckTaskDays: number; noTasksByWeekday: number; defaultTaskHours: number };
  utilization: { overloadPct: number; roomPct: number; fragmentedProjects: number; hoursPerWeek: number; newLeadPct: number; newMemberPct: number };
  /** workingDays: the days of a week that count (0 = Sunday … 6 = Saturday); lateness counts only these. */
  cadence: { weekStartDay: number; checkinDay: number; reviewDay: number; historyWeeks: number; horizonWeeks: number; workingDays?: number[] };
  /** What stays open on done work, and what a box dragged outside its workstream's bar does: stretch the bar (default) or stop at its edge. */
  lockRules?: { microOpenWhenDone: string[]; taskOpenWhenDone: string[]; outsideBar?: 'stretch' | 'refuse' };
  /** Roles that may use the Timeline's Edit plan (none = everyone who may change the plan). */
  editPlanRoles?: string[];
  /** Roles that may comment (none = everyone except read-only viewers). */
  commentRoles?: string[];
  /** How long the "· Undo" message stays after a change, in seconds (it stays while the pointer is over it). */
  undoSeconds: number;
  /** The colours a phase can have, in the order new phases take them. Never the status red, amber or green. */
  phaseColors: { key: string; name: string; value: string }[];
  portfolios: PortfolioDef[];
  fields: FieldDef[];
  viewerRoles: ViewerRoleDef[];
  nav: NavDef[];
  searchPhrases: SearchPhraseDef[];
  groupings: GroupingDef[];
  defaultGrouping: string;
  views: {
    cockpit: {
      columns: ColumnDef[];
      collapseGreen: boolean;
      /** groups sort by these health counts in order, most first */
      groupSort: HealthKey[];
    };
    review: { sections: ReviewSectionDef[]; defaultLayout: 'portfolio' | 'reason' };
    project: { columns: ColumnDef[]; trendWeeks: number };
    timeline: { weeksBack: number; weeksAhead: number; defaultFilter: 'slipping' | 'due_soon' | 'all'; tallRowsUpTo: number; doubleClickMs: number; minRows: number; minColWidth: number; newPhaseWeeks: number; nameMax: number };
    utilization: { weeksBack: number; weeksAhead: number; defaultFilter: 'flagged' | 'all' };
    /** View as: how many names a role lists before you type; typing finds anyone in the directory */
    viewAs?: { listMax: number };
    /** What each row shows, per level: its facts in priority order, each at a layer (Show less, open for more). */
    rowFacts?: RowFactsDef[];
  };
  templates: TemplateDef[];
  sampleData: {
    seed: number;
    projectCount: number;
    /** the sample projects fixed by name, client, template and start; drawn at random when missing */
    projects?: SampleProjectDef[];
    /** the week that each sample project's weeksIn counts to */
    projectsAsOf?: string;
    peopleCount: number;
    leadCount: number;
    /** fictional clients per portfolio key, so sectors match portfolios */
    clientsByPortfolio: Record<string, string[]>;
    /** fictional weekly notes from portfolio managers (proposed feature) */
    portfolioNotes: string[];
    /** commitments per project per week, low and high */
    microsPerWeek: [number, number];
    /** extra micro achievement titles used to reach the weekly volume */
    extraMicro: { title: string; doneMeans: string }[];
    taskTitles: string[];
    unplannedTaskTitles: string[];
    blockers: { text: string; needs: BlockerNeeds }[];
    carryReasons: string[];
    evidenceLabels: string[];
    followUps: string[];
    teams: string[];
    firstNames: string[];
    lastNames: string[];
    /** project behaviour profiles and their share of projects */
    profiles: ProfileDef[];
    workloadTarget: [number, number];
    lifecycle: Record<string, number>;
    fieldSamples: Record<string, string[]>;
    missReasons: string[];
  };
  placeholders: PlaceholderDef[];
};

