import { safeFetchImage } from "@lumi/module-kit";
import { roundRect } from "@lumi/ui";
import { createCanvas, type Image, loadImage } from "canvas";

const CARD_WIDTH = 820;
const CARD_HEIGHT = 460;

const Font = "sans-serif";

export interface BalanceCardData {
  username: string;
  avatarUrl: string;
  balance: string;
  bankBalance: string;
  currencyName: string;
  totalEarned?: string;
  totalSpent?: string;
}

function formatAmount(value: string | undefined): string {
  if (!value) return "0";
  const numeric = Number(value);
  return Number.isFinite(numeric)
    ? numeric.toLocaleString("en-US")
    : value;
}

export async function generateBalanceCard(
  data: BalanceCardData,
): Promise<Buffer> {
  const canvas = createCanvas(CARD_WIDTH, CARD_HEIGHT);
  const ctx = canvas.getContext("2d");

  const gradient = ctx.createLinearGradient(0, 0, CARD_WIDTH, CARD_HEIGHT);
  gradient.addColorStop(0, "#161625");
  gradient.addColorStop(1, "#1d1d33");
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, CARD_WIDTH, CARD_HEIGHT);

  ctx.fillStyle = "rgba(88, 101, 242, 0.12)";
  ctx.beginPath();
  ctx.arc(CARD_WIDTH - 60, 40, 190, 0, Math.PI * 2);
  ctx.fill();

  let avatar: Image | null = null;
  try {
    const { buffer } = await safeFetchImage(data.avatarUrl);
    avatar = await loadImage(buffer);
  } catch {}

  const avatarSize = 104;
  const avatarX = 40;
  const avatarY = 40;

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
    ctx.fillStyle = "#5865f2";
    ctx.fillRect(avatarX, avatarY, avatarSize, avatarSize);
    ctx.fillStyle = "#fff";
    ctx.font = `bold 44px ${Font}`;
    ctx.textAlign = "center";
    ctx.fillText(
      data.username.charAt(0).toUpperCase(),
      avatarX + avatarSize / 2,
      avatarY + avatarSize / 2 + 15,
    );
  }
  ctx.restore();

  ctx.strokeStyle = "#5865f2";
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.arc(
    avatarX + avatarSize / 2,
    avatarY + avatarSize / 2,
    avatarSize / 2,
    0,
    Math.PI * 2,
  );
  ctx.stroke();

  const nameX = avatarX + avatarSize + 24;

  ctx.fillStyle = "#fff";
  ctx.font = `bold 30px ${Font}`;
  ctx.textAlign = "left";
  ctx.fillText(data.username, nameX, avatarY + 42);

  ctx.fillStyle = "#9aa0aa";
  ctx.font = `17px ${Font}`;
  ctx.fillText(`${data.currencyName} balance`, nameX, avatarY + 74);

  const boxWidth = (CARD_WIDTH - 100) / 2;
  const boxHeight = 96;
  const walletX = 40;
  const walletY = 176;
  const bankX = walletX + boxWidth + 20;

  drawStatBox(
    ctx,
    walletX,
    walletY,
    boxWidth,
    boxHeight,
    "Wallet",
    formatAmount(data.balance),
    "#5865f2",
  );
  drawStatBox(
    ctx,
    bankX,
    walletY,
    boxWidth,
    boxHeight,
    "Bank",
    formatAmount(data.bankBalance),
    "#3ba55d",
  );

  const statsY = walletY + boxHeight + 22;
  const statsWidth = boxWidth;

  drawStatBox(
    ctx,
    walletX,
    statsY,
    statsWidth,
    82,
    "Total earned",
    formatAmount(data.totalEarned),
    "#3ba55d",
  );
  drawStatBox(
    ctx,
    bankX,
    statsY,
    statsWidth,
    82,
    "Total spent",
    formatAmount(data.totalSpent),
    "#ed4245",
  );

  ctx.fillStyle = "#6b7280";
  ctx.font = `13px ${Font}`;
  ctx.textAlign = "center";
  ctx.fillText("Lumi Economy", CARD_WIDTH / 2, CARD_HEIGHT - 22);

  return canvas.toBuffer("image/png");
}

function drawStatBox(
  ctx: ReturnType<ReturnType<typeof createCanvas>["getContext"]>,
  x: number,
  y: number,
  width: number,
  height: number,
  label: string,
  value: string,
  accent: string,
): void {
  ctx.fillStyle = "rgba(255, 255, 255, 0.05)";
  roundRect(ctx, x, y, width, height, 14);
  ctx.fill();

  ctx.fillStyle = `${accent}40`;
  roundRect(ctx, x, y, 4, height, 2);
  ctx.fill();

  ctx.fillStyle = accent;
  ctx.font = `bold 13px ${Font}`;
  ctx.textAlign = "left";
  ctx.fillText(label.toUpperCase(), x + 24, y + 28);

  ctx.fillStyle = "#fff";
  ctx.font = `bold 30px ${Font}`;
  ctx.fillText(value, x + 24, y + height - 24);
}
