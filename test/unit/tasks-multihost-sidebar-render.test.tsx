/**
 * Rendered TasksSidebarEntry with two Paseo hosts: proves the sidebar counts
 * include waiting questions from remote hosts, opens the question dialog with
 * the remote host label, and submits answers to the remote host's API without
 * running local-only availability checks.
 */
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import TestRenderer, { act, type ReactTestInstance } from "react-test-renderer";
import "./helpers/quiet-renderer";
import { createFakePaseo, makeAgent, makeWorkspace } from "./helpers/fake-paseo";

vi.hoisted(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

vi.mock("react-native", async () => {
  const rn = await import("./helpers/rn-mock");
  const AppState = { currentState: "active", addEventListener: () => ({ remove() {} }) };
  return { ...rn, AppState, default: { ...rn.default, AppState } };
});

vi.mock("@getpaseo/plugin/client/ui", async () => {
  const rn = await import("./helpers/rn-mock");
  const React = await import("react");
  type Props = Record<string, unknown> & { children?: React.ReactNode };
  function Modal(props: Props) {
    return props.open ? React.createElement("Modal", null, props.children) : null;
  }
  Modal.Content = (props: Props) => React.createElement("ModalContent", null, props.children);
  return {
    SidebarRow: (props: Record<string, unknown> & { trailing?: React.ReactNode }) =>
      React.createElement("SidebarRow", { label: props.label }, props.trailing),
    Icon: (props: Props) => React.createElement("Icon", { name: props.name }),
    Modal,
    ScrollView: rn.ScrollView,
    TextInput: rn.TextInput,
    useToast: () => ({ show() {}, error() {} }),
    copyText: async () => {},
  };
});

const mocks = vi.hoisted(() => ({
  own: null as unknown,
  remote: null as unknown,
  availabilityCalls: [] as string[][],
  settings: null as Record<string, unknown> | null,
}));

vi.mock("@getpaseo/plugin/client", () => ({
  usePaseo: () => mocks.own,
  useHosts: () => [
    { serverId: "srv-own", label: "bigmac", status: "online" },
    { serverId: "srv-remote", label: "vps-hub", status: "online" },
  ],
  getPaseoClient: (serverId: string) => {
    if (serverId === "srv-remote") return mocks.remote;
    throw new Error(`Unknown host: ${serverId}`);
  },
  useRpc: (contract: { name: string }) => async (input: { agentIds?: string[] }) => {
    if (contract.name === "tasks.availability") {
      mocks.availabilityCalls.push(input.agentIds ?? []);
      return { entries: (input.agentIds ?? []).map((agentId) => ({ agentId, availability: { issue: null, blocked: {} } })) };
    }
    return {};
  },
  useSettings: (definition?: { id?: string }) =>
    mocks.settings && definition?.id === "tasks"
      ? { status: "ready", values: mocks.settings, revision: "1", saving: false, saveError: null }
      : { status: "loading" },
}));

import { DEFAULT_TASKS_SETTINGS } from "../../shared/tasks-settings";
import { TasksSidebarEntry } from "../../client/tasks/board/sidebar-entry";

const THEME = {
  colors: {
    surface0: "#ffffff",
    surface1: "#f7f7f8",
    surface2: "#efeff1",
    border: "#e2e2e6",
    foreground: "#1b1b1f",
    foregroundMuted: "#6b6b75",
    accent: "#3b6fe0",
    accentForeground: "#ffffff",
    statusSuccess: "#1f8a5b",
    statusWarning: "#a36a00",
    statusDanger: "#d93636",
  },
};

function textOf(node: ReactTestInstance): string {
  return node.children.map((child) => (typeof child === "string" ? child : textOf(child))).join("");
}

describe("TasksSidebarEntry multi-host counts and questions", () => {
  afterEach(() => {
    mocks.availabilityCalls = [];
    mocks.own = null;
    mocks.remote = null;
    mocks.settings = null;
  });

  it("counts waiting questions from both local and remote hosts and submits remote answers to the remote API", async () => {
    const questionPerm = (id: string, prompt: string) => ({
      id,
      provider: "claude" as const,
      name: "AskUserQuestion",
      kind: "question" as const,
      input: {
        questions: [
          {
            question: prompt,
            header: "Choice",
            options: [{ label: "Yes", description: "Proceed" }, { label: "No", description: "Stop" }],
            multiSelect: false,
          },
        ],
      },
    });

    const ownFake = createFakePaseo({
      workspaces: [makeWorkspace({ id: "ws-local", projectId: "prj-local", name: "paseo" })],
      agents: [
        makeAgent({
          id: "agent-local",
          workspaceId: "ws-local",
          status: "idle",
          requiresAttention: true,
          attentionReason: "permission",
          attentionTimestamp: "2026-12-09T11:00:00.000Z",
          updatedAt: "2026-12-09T11:00:00.000Z",
          pendingPermissions: [questionPerm("perm-local", "Local question?")],
        }),
      ],
    });
    const remoteFake = createFakePaseo({
      workspaces: [makeWorkspace({ id: "ws-remote", projectId: "prj-remote", name: "ade" })],
      agents: [
        makeAgent({
          id: "agent-remote",
          workspaceId: "ws-remote",
          status: "idle",
          requiresAttention: true,
          attentionReason: "permission",
          attentionTimestamp: "2026-12-09T10:00:00.000Z",
          updatedAt: "2026-12-09T10:00:00.000Z",
          pendingPermissions: [questionPerm("perm-remote", "Remote question on vps-hub?")],
        }),
      ],
    });

    const withTimeline = (api: typeof ownFake.paseo) => ({
      ...api,
      agents: {
        ...api.agents,
        ref: (agent: Parameters<typeof api.agents.ref>[0]) => ({
          ...api.agents.ref(agent),
          timeline: {
            refetch: async () => ({ error: null, entries: [], epoch: "test", endCursor: null, window: { nextSeq: 0 } }),
            subscribe: () => Object.assign(() => {}, { ready: Promise.resolve() }),
          },
        }),
      },
    });
    mocks.own = withTimeline(ownFake.paseo);
    mocks.remote = withTimeline(remoteFake.paseo);
    mocks.settings = { ...DEFAULT_TASKS_SETTINGS, enabled: true, sidebar: { count: "all" } };

    let tree!: TestRenderer.ReactTestRenderer;
    await act(async () => {
      tree = TestRenderer.create(
        React.createElement(TasksSidebarEntry, {
          host: { id: "srv-own", label: "bigmac" },
          theme: THEME as never,
          layout: { compact: false, platform: "web" },
          currentScreen: null,
          openScreen: vi.fn(),
          openPopover: vi.fn(),
        }),
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    const needsInputBadge = tree.root.findByProps({ testID: "sidebar-count-needs_input" });
    expect(textOf(needsInputBadge)).toBe("2");

    // Clicking the waiting badge opens the longest-waiting question first (the remote one on vps-hub).
    const openBtn = tree.root.findByProps({ testID: "sidebar-open-questions" });
    await act(async () => {
      openBtn.props.onPress({ stopPropagation() {} });
      await Promise.resolve();
    });

    const contextHeader = tree.root.findByProps({ testID: "task-question-context" });
    expect(textOf(contextHeader)).toContain("vps-hub");
    expect(textOf(tree.root)).toContain("Remote question on vps-hub?");

    // Select option "Yes" and submit: answer goes to remoteFake, NOT ownFake, and local availability RPC is skipped.
    const option = tree.root.findAll((node) => typeof node.props.onPress === "function" && textOf(node).includes("Yes"))[0]!;
    await act(async () => {
      option.props.onPress();
    });
    const submitBtn = tree.root.findByProps({ testID: "task-question-submit" });
    await act(async () => {
      submitBtn.props.onPress();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(mocks.availabilityCalls).toEqual([]);
    expect(remoteFake.calls.some((call) => call.method === "agents.ref.respondToPermission")).toBe(true);
    expect(ownFake.calls.some((call) => call.method === "agents.ref.respondToPermission")).toBe(false);

    await act(async () => {
      tree.unmount();
    });
  });
});
