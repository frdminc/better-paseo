/**
 * Multi-host sidebar counts & question dialog: counts and waiting questions from
 * every online Paseo host merge into the Tasks sidebar row, respect host and
 * workspace filters, and route question answers straight to the card's own host.
 */
import { describe, expect, it, vi } from "vitest";
vi.mock("react-native", async () => import("./helpers/rn-mock"));
import { mergeSidebarCounts, scopeForOwnHost, scopeForRemoteHost, type BoardHosts } from "../../client/tasks/data/hosts";
import type { SidebarCounts } from "../../client/tasks/data";
import { previewSampleCards as sampleCards } from "../../client/tasks/sample-cards";
import type { BoardFilters, TaskCard } from "../../client/tasks/model";

const NOW = Date.parse("2026-12-09T12:00:00.000Z");

function questionCard(id: string, waitingAtMs: number, overrides: Partial<TaskCard> = {}): TaskCard {
  const base = sampleCards(NOW).find((card) => card.lane === "needs_input")!;
  const iso = new Date(waitingAtMs).toISOString();
  return {
    ...base,
    id,
    title: id,
    timing: {
      ...base.timing,
      attentionAt: iso,
      updatedAt: iso,
    },
    location: {
      ...base.location,
      workspaceId: `ws-${id}`,
      projectId: `prj-${id}`,
    },
    ...overrides,
  };
}

function filters(over: Partial<BoardFilters> = {}): BoardFilters {
  return {
    query: "",
    workspaceIds: [],
    providers: [],
    labels: [],
    hosts: [],
    hideSubtasks: false,
    ...over,
  };
}

describe("multi-host sidebar counts", () => {
  const hosts: BoardHosts = {
    multi: true,
    all: [
      { id: "srv-local", label: "bigmac" },
      { id: "srv-vps", label: "vps-hub" },
      { id: "srv-mac", label: "mac" },
    ],
    remotes: [
      { id: "srv-vps", label: "vps-hub", api: {} as never },
      { id: "srv-mac", label: "mac", api: {} as never },
    ],
    away: [],
  };

  it("merges counts and orders waiting question cards across all online hosts", () => {
    const localQ = questionCard("q-local", NOW - 10_000);
    const vpsQ = questionCard("q-vps", NOW - 60_000);
    const macQ = questionCard("q-mac", NOW - 30_000);

    const own: SidebarCounts = {
      needsInput: 1,
      running: 2,
      review: 1,
      ready: true,
      questions: [localQ],
      hidden: [],
    };
    const merged = mergeSidebarCounts(own, hosts, [
      {
        host: hosts.remotes[0]!,
        counts: { needsInput: 1, running: 3, review: 0, ready: true, questions: [vpsQ], hidden: [] },
      },
      {
        host: hosts.remotes[1]!,
        counts: { needsInput: 1, running: 0, review: 2, ready: true, questions: [macQ], hidden: [] },
      },
    ]);

    expect(merged.ready).toBe(true);
    expect(merged.needsInput).toBe(3);
    expect(merged.running).toBe(5);
    expect(merged.review).toBe(3);
    expect(merged.questions?.map((card) => ({ id: card.id, host: card.host?.label, remote: card.host?.remote }))).toEqual([
      { id: "q-vps", host: "vps-hub", remote: true },
      { id: "q-mac", host: "mac", remote: true },
      { id: "q-local", host: "bigmac", remote: false },
    ]);
    // Remote question workspace IDs are scoped to their host.
    expect(merged.questions?.[0]?.location.workspaceId).toBe("srv-vps/ws-q-vps");
    expect(merged.questions?.[2]?.location.workspaceId).toBe("ws-q-local");
  });

  it("returns local counts progressively even while a remote host is still loading", () => {
    const own: SidebarCounts = {
      needsInput: 1,
      running: 1,
      review: 0,
      ready: true,
      questions: [questionCard("q-local", NOW - 5_000)],
    };
    const merged = mergeSidebarCounts(own, hosts, [
      {
        host: hosts.remotes[0]!,
        counts: { needsInput: 9, running: 9, review: 9, ready: false, questions: [questionCard("q-unready", NOW - 90_000)] },
      },
    ]);

    expect(merged.ready).toBe(true);
    expect(merged.needsInput).toBe(1);
    expect(merged.running).toBe(1);
    expect(merged.questions?.map((c) => c.id)).toEqual(["q-local"]);
  });

  it("excludes local counts when ownIncluded is false (host filter selects remote host only)", () => {
    const own: SidebarCounts = {
      needsInput: 2,
      running: 1,
      review: 1,
      ready: true,
      questions: [questionCard("q-local", NOW - 5_000)],
    };
    const merged = mergeSidebarCounts(
      own,
      hosts,
      [
        {
          host: hosts.remotes[0]!,
          counts: { needsInput: 1, running: 0, review: 0, ready: true, questions: [questionCard("q-vps", NOW - 20_000)] },
        },
      ],
      false,
    );

    expect(merged.ready).toBe(true);
    expect(merged.needsInput).toBe(1);
    expect(merged.running).toBe(0);
    expect(merged.questions?.map((c) => c.id)).toEqual(["q-vps"]);
  });

  it("translates host and scoped workspace filters per host", () => {
    const remoteOnly = { filters: filters({ hosts: ["srv-vps"] }) };
    expect(scopeForOwnHost(remoteOnly, "srv-local", hosts)).toBeNull();
    expect(scopeForRemoteHost(remoteOnly, "srv-vps")?.filters.hosts).toEqual([]);
    expect(scopeForRemoteHost(remoteOnly, "srv-mac")).toBeNull();

    const mixedWorkspaces = { filters: filters({ workspaceIds: ["ws-local", "srv-vps/ws-remote"] }) };
    expect(scopeForOwnHost(mixedWorkspaces, "srv-local", hosts)?.filters.workspaceIds).toEqual(["ws-local"]);
    expect(scopeForRemoteHost(mixedWorkspaces, "srv-vps")?.filters.workspaceIds).toEqual(["ws-remote"]);
    expect(scopeForRemoteHost(mixedWorkspaces, "srv-mac")).toBeNull();
  });

  it("leaves single-host counts untouched", () => {
    const singleHosts: BoardHosts = {
      multi: false,
      all: [{ id: "srv-local", label: "bigmac" }],
      remotes: [],
      away: [],
    };
    const own: SidebarCounts = { needsInput: 1, running: 2, review: 3, ready: true };
    expect(mergeSidebarCounts(own, singleHosts, [])).toBe(own);
  });
});
