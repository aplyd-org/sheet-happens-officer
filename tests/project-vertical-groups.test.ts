import { describe, expect, it } from "vitest";
import { UNCLASSIFIED, groupByVertical } from "@/app/(app)/projects/vertical-groups";

const v = (id: string, name: string, retired = false) => ({ id, name, retired });
const p = (name: string, vertical: ReturnType<typeof v> | null) => ({ name, vertical });

describe("groupByVertical", () => {
  it("groups delivery projects under their vertical, active A–Z (ignoring case), retired next, Unclassified last", () => {
    const growth = v("g", "growth");
    const marketing = v("m", "Marketing");
    const old = v("o", "Archive Ops", true);
    const groups = groupByVertical([
      p("Site", marketing), p("Loose", null), p("Leads", growth), p("Legacy", old), p("Ads", marketing),
    ]);
    expect(groups.map((g) => g.name)).toEqual(["growth", "Marketing", "Archive Ops", "Unclassified"]);
    expect(groups[1].projects.map((x) => x.name)).toEqual(["Site", "Ads"]);
    expect(groups[2].retired).toBe(true);
    expect(groups[3].key).toBe(UNCLASSIFIED);
  });

  it("leaves out verticals with no projects and returns nothing for an empty list", () => {
    expect(groupByVertical([p("Only", null)]).map((g) => g.name)).toEqual(["Unclassified"]);
    expect(groupByVertical([])).toEqual([]);
  });
});
