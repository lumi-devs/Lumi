import { safeFetchImage } from "@lumi/module-kit";
import { roundRect } from "@lumi/ui";
import { createCanvas, loadImage } from "canvas";

const CARD_WIDTH = 934;
const CARD_HEIGHT = 282;

interface RankCardData {
  username: string;
  discriminator?: string;
  avatarUrl: string;
  level: number;
  xp: number;
  xpToNext: number;
  rank: number;
  totalUsers: number;
  guildName?: string;
}

export async function generateRankCard(data: RankCardData): Promise<Buffer> {
  const canvas = createCanvas(CARD_WIDTH, CARD_HEIGHT);
  const ctx = canvas.getContext("2d");

  const gradient = ctx.createLinearGradient(0, 0, CARD_WIDTH, CARD_HEIGHT);
  gradient.addColorStop(0, "#1e1e2e");
  gradient.addColorStop(1, "#2a2a3e");
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, CARD_WIDTH, CARD_HEIGHT);

  ctx.fillStyle = "rgba(76, 110, 245, 0.1)";
  ctx.beginPath();
  ctx.arc(CARD_WIDTH - 100, 100, 150, 0, Math.PI * 2);
  ctx.fill();

  let avatar: Awaited<ReturnType<typeof loadImage>> | null = null;
  try {
    const { buffer } = await safeFetchImage(data.avatarUrl);
    avatar = await loadImage(buffer);
  } catch {
    avatar = null;
  }

  const avatarSize = 180;
  const avatarX = 60;
  const avatarY = 51;

  ctx.save();
  ctx.beginPath();
  ctx.arc(
    avatarX + avatarSize / 2,
    avatarY + avatarSize / 2,
    avatarSize / 2,
    0,
    Math.PI * 2,
  );
  ctx.clip();

  if (avatar) {
    ctx.drawImage(avatar, avatarX, avatarY, avatarSize, avatarSize);
  } else {
    ctx.fillStyle = "#4c6ef5";
    ctx.fillRect(avatarX, avatarY, avatarSize, avatarSize);
    ctx.fillStyle = "#fff";
    ctx.font = "bold 60px sans-serif";
    ctx.textAlign = "center";
    ctx.fillText(
      data.username.charAt(0).toUpperCase(),
      avatarX + avatarSize / 2,
      avatarY + avatarSize / 2 + 20,
    );
  }
  ctx.restore();

  ctx.strokeStyle = "#4c6ef5";
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.arc(
    avatarX + avatarSize / 2,
    avatarY + avatarSize / 2,
    avatarSize / 2,
    0,
    Math.PI * 2,
  );
  ctx.stroke();

  ctx.fillStyle = "#fff";
  ctx.font = "bold 36px sans-serif";
  ctx.textAlign = "left";
  const username = data.discriminator
    ? `${data.username}#${data.discriminator}`
    : data.username;
  ctx.fillText(username, 270, 110);

  if (data.guildName) {
    ctx.fillStyle = "#adb5bd";
    ctx.font = "20px sans-serif";
    ctx.fillText(data.guildName, 270, 145);
  }

  ctx.fillStyle = "#ffd43b";
  ctx.font = "bold 24px sans-serif";
  ctx.fillText(`Rank #${data.rank} / ${data.totalUsers}`, 270, 185);

  ctx.fillStyle = "#fff";
  ctx.font = "bold 42px sans-serif";
  ctx.fillText(`Level ${data.level}`, 270, 235);

  const barX = 270;
  const barY = 250;
  const barWidth = 600;
  const barHeight = 16;
  const requirement = data.xp + data.xpToNext;
  const progress =
    requirement > 0 ? Math.min(1, Math.max(0, data.xp / requirement)) : 1;

  ctx.fillStyle = "#2d2d3d";
  ctx.beginPath();
  roundRect(ctx, barX, barY, barWidth, barHeight, 8);
  ctx.fill();

  const progressWidth = barWidth * progress;
  if (progressWidth > 0) {
    const barGradient = ctx.createLinearGradient(
      barX,
      0,
      barX + progressWidth,
      0,
    );
    barGradient.addColorStop(0, "#4c6ef5");
    barGradient.addColorStop(1, "#9775fa");
    ctx.fillStyle = barGradient;
    ctx.beginPath();
    roundRect(ctx, barX, barY, Math.max(progressWidth, 8), barHeight, 8);
    ctx.fill();
  }

  ctx.fillStyle = "#fff";
  ctx.font = "16px sans-serif";
  ctx.textAlign = "right";
  ctx.fillText(
    data.xpToNext === 0 ? "MAX LEVEL" : `${data.xp} / ${requirement} XP`,
    barX + barWidth - 10,
    barY + 13,
  );

  return canvas.toBuffer("image/png");
}
