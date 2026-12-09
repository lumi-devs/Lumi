import { describe, expect, it } from "vitest";
import { channelChangeCard, threadChangeCard } from "../events/channels.js";
import {
  memberJoinCard,
  memberLeaveCard,
  memberNicknameCard,
  memberProfileCard,
  memberRolesCard,
  memberTimeoutCard,
} from "../events/members.js";
import {
  messageBulkDeleteCard,
  messageCreateCard,
  messageDeleteCard,
  messageEditCard,
} from "../events/messages.js";
import { moderationBanCard } from "../events/moderation.js";
import { roleChangeCard } from "../events/roles.js";
import { serverUpdateCard } from "../events/server.js";
import { voiceChangeCard } from "../events/voice.js";
import { renderLogCard } from "../format.js";

const guild = { id: "guild-1", name: "Test Guild" };
const at = new Date("2026-01-01T00:00:00Z");
const avatarUrl = "https://cdn.example/avatar.png";
const memberId = "111111111111111111";
const actorId = "222222222222222222";
const channelId = "333333333333333333";

describe("member formatters", () => {
  it("renders a join card", () => {
    expect(
      memberJoinCard({
        guild,
        memberId,
        avatarUrl,
        accountCreatedAt: new Date("2024-01-01T00:00:00Z"),
        joinedAt: at,
        memberCount: 42,
        at,
      }),
    ).toMatchSnapshot();
  });

  it("renders a voluntary leave card", () => {
    expect(
      memberLeaveCard({
        guild,
        memberId,
        avatarUrl,
        joinedAt: at,
        kicked: false,
        at,
      }),
    ).toMatchSnapshot();
  });

  it("renders a kick card with actor and reason", () => {
    expect(
      memberLeaveCard({
        guild,
        memberId,
        avatarUrl,
        joinedAt: at,
        kicked: true,
        actorId,
        reason: "Repeated spam",
        at,
      }),
    ).toMatchSnapshot();
  });

  it("renders a nickname card", () => {
    expect(
      memberNicknameCard({
        guild,
        memberId,
        before: "Old Nick",
        after: "New Nick",
        actorId,
        reason: "Requested",
        avatarUrl,
        at,
      }),
    ).toMatchSnapshot();
  });

  it("renders a member role card with bounded role lists", () => {
    expect(
      memberRolesCard({
        guild,
        memberId,
        added: ["1", "2", "3", "4", "5", "6", "7", "8", "9", "10", "11", "12"],
        removed: ["13"],
        actorId,
        avatarUrl,
        at,
      }),
    ).toMatchSnapshot();
  });

  it("renders timeout apply and removal cards", () => {
    expect(
      memberTimeoutCard({
        guild,
        memberId,
        applied: true,
        until: new Date("2026-01-01T01:00:00Z"),
        actorId,
        reason: "Cool down",
        avatarUrl,
        at,
      }),
    ).toMatchSnapshot();
    expect(
      memberTimeoutCard({
        guild,
        memberId,
        applied: false,
        until: null,
        actorId,
        avatarUrl,
        at,
      }),
    ).toMatchSnapshot();
  });

  it("renders a profile card", () => {
    expect(
      memberProfileCard({
        guild,
        memberId,
        usernameBefore: "old_name",
        usernameAfter: "new_name",
        avatarChanged: true,
        actorId: memberId,
        avatarUrl,
        at,
      }),
    ).toMatchSnapshot();
  });
});

describe("message formatters", () => {
  it("renders a message create card", () => {
    expect(
      messageCreateCard({
        guild,
        channelId,
        messageId: "444444444444444444",
        authorId: memberId,
        content: "hello world",
        attachmentNames: ["one.png", "two.txt"],
        attachmentCount: 2,
        avatarUrl,
        at,
      }),
    ).toMatchSnapshot();
  });

  it("renders an edit card", () => {
    expect(
      messageEditCard({
        guild,
        channelId,
        messageId: "444444444444444444",
        authorId: memberId,
        before: "before",
        after: "after",
        avatarUrl,
        at,
      }),
    ).toMatchSnapshot();
  });

  it("renders a delete card for an uncached message", () => {
    expect(
      messageDeleteCard({
        guild,
        channelId,
        messageId: "444444444444444444",
        authorId: null,
        content: null,
        at,
      }),
    ).toMatchSnapshot();
  });

  it("renders a bounded bulk delete summary", () => {
    expect(
      messageBulkDeleteCard({
        guild,
        channelId,
        count: 10,
        entries: Array.from({ length: 10 }, (_, index) => ({
          authorId: memberId,
          content: `message ${index + 1}`,
        })),
        actorId,
        reason: "Purge",
        at,
      }),
    ).toMatchSnapshot();
  });
});

describe("role, channel, and server formatters", () => {
  it("renders role create, update, and delete cards", () => {
    expect(
      roleChangeCard({
        guild,
        roleId: "555555555555555555",
        kind: "created",
        actorId,
        changes: [
          { label: "Name", value: "`Moderator`" },
          { label: "Color", value: "#ff0000" },
          { label: "Flags", value: "Hoisted · Mentionable" },
        ],
        at,
      }),
    ).toMatchSnapshot();
    expect(
      roleChangeCard({
        guild,
        roleId: "555555555555555555",
        kind: "updated",
        actorId,
        reason: "Rebrand",
        changes: [
          { label: "Name", value: "`Old` → `New`" },
          { label: "Permissions", value: "added ManageGuild" },
        ],
        at,
      }),
    ).toMatchSnapshot();
    expect(
      roleChangeCard({
        guild,
        roleId: "555555555555555555",
        kind: "deleted",
        actorId,
        changes: [{ label: "Name", value: "`Moderator`" }],
        at,
      }),
    ).toMatchSnapshot();
  });

  it("renders channel change cards", () => {
    expect(
      channelChangeCard({
        guild,
        channelId,
        kind: "updated",
        actorId,
        changes: [
          { label: "Name", value: "`old` → `new`" },
          {
            label: "Settings",
            value: "Slowmode Off → 10s · NSFW On",
          },
        ],
        at,
      }),
    ).toMatchSnapshot();
  });

  it("renders thread change cards", () => {
    expect(
      threadChangeCard({
        guild,
        threadId: channelId,
        created: true,
        parentId: "666666666666666666",
        threadName: "Support thread",
        actorId,
        at,
      }),
    ).toMatchSnapshot();
    expect(
      threadChangeCard({
        guild,
        threadId: channelId,
        created: false,
        parentId: "666666666666666666",
        threadName: "Support thread",
        actorId,
        at,
      }),
    ).toMatchSnapshot();
  });

  it("renders a server update card", () => {
    expect(
      serverUpdateCard({
        guild,
        actorId,
        reason: "Rename",
        changes: [
          { label: "Name", value: "`Old` → `New`" },
          { label: "Icon", value: "Updated" },
        ],
        at,
      }),
    ).toMatchSnapshot();
  });
});

describe("voice and moderation formatters", () => {
  it("renders voice cards", () => {
    expect(
      voiceChangeCard({
        guild,
        memberId,
        kind: "joined",
        toChannelId: channelId,
        memberCount: 3,
        avatarUrl,
        at,
      }),
    ).toMatchSnapshot();
    expect(
      voiceChangeCard({
        guild,
        memberId,
        kind: "moved",
        fromChannelId: channelId,
        toChannelId: "777777777777777777",
        actorId,
        at,
      }),
    ).toMatchSnapshot();
    expect(
      voiceChangeCard({
        guild,
        memberId,
        kind: "state",
        flags: ["Server muted", "Camera on"],
        actorId,
        at,
      }),
    ).toMatchSnapshot();
  });

  it("renders ban and unban cards", () => {
    expect(
      moderationBanCard({
        guild,
        userId: memberId,
        banned: true,
        actorId,
        reason: "Raid",
        avatarUrl,
        at,
      }),
    ).toMatchSnapshot();
    expect(
      moderationBanCard({
        guild,
        userId: memberId,
        banned: false,
        actorId,
        at,
      }),
    ).toMatchSnapshot();
  });
});

describe("bounds", () => {
  it("bounds message content to the configured limit", () => {
    const model = messageCreateCard({
      guild,
      channelId,
      messageId: "444444444444444444",
      authorId: memberId,
      content: "x".repeat(5000),
      at,
    });
    const content = model.details.find((entry) => entry.label === "Content");
    expect(content?.value.length).toBeLessThan(1100);
  });

  it("bounds audit reasons and role lists", () => {
    const leave = memberLeaveCard({
      guild,
      memberId,
      kicked: true,
      actorId,
      reason: "y".repeat(1000),
      at,
    });
    const reason = leave.context.find((entry) => entry.label === "Reason");
    expect(reason?.value.length).toBeLessThan(420);

    const roles = memberRolesCard({
      guild,
      memberId,
      added: Array.from({ length: 30 }, (_, index) => String(index + 1)),
      removed: [],
      at,
    });
    const added = roles.details.find((entry) => entry.label === "Added");
    expect(added?.value).toContain("and 20 more");
    expect(added?.value.length).toBeLessThan(600);
  });

  it("keeps bulk delete entries bounded and non-empty", () => {
    const model = messageBulkDeleteCard({
      guild,
      channelId,
      count: 50,
      entries: Array.from({ length: 50 }, (_, index) => ({
        authorId: memberId,
        content: `message ${index + 1}`,
      })),
      at,
    });
    expect(model.details).toHaveLength(5);
    expect(model.details.every((entry) => entry.value.length > 0)).toBe(true);
    expect(model.details.at(-1)?.value).toContain("47 more not shown.");
  });

  it("drops empty detail rows and caps card sections", () => {
    const model = memberNicknameCard({
      guild,
      memberId,
      before: null,
      after: null,
      at,
    });
    expect(
      model.details.every((entry) => entry.value.length > 0),
    ).toBe(true);
    const card = renderLogCard(model);
    expect(card.components).toHaveLength(1);
  });
});
