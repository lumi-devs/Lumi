import { safeFetchImage } from "@lumi/module-kit";
import { roundRect } from "@lumi/ui";
import {
  type CanvasRenderingContext2D,
  createCanvas,
  type Image,
  loadImage,
} from "canvas";

const CARD_WIDTH = 900;
const CARD_HEIGHT = 660;

const Font = "sans-serif";

export interface ShopItemData {
  id: string;
  name: string;
  description: string;
  price: number;
  type: "role" | "perk";
  roleId?: string;
  source?: "guild" | "global";
  durationDays?: number;
  stockLeft?: number | null;
  soldOut?: boolean;
}

export interface ShopCardData {
  guildName: string;
  guildIconUrl: string | null;
  currencyName: string;
  currencySymbol: string;
  items: ShopItemData[];
  page: number;
  totalPages: number;
}

export async function generateShopCard(data: ShopCardData): Promise<Buffer> {
  const canvas = createCanvas(CARD_WIDTH, CARD_HEIGHT);
  const ctx = canvas.getContext("2d");

  const gradient = ctx.createLinearGradient(0, 0, CARD_WIDTH, CARD_HEIGHT);
  gradient.addColorStop(0, "#1a1a2e");
  gradient.addColorStop(1, "#16213e");
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, CARD_WIDTH, CARD_HEIGHT);

  ctx.fillStyle = "rgba(255, 212, 59, 0.06)";
  ctx.beginPath();
  ctx.arc(CARD_WIDTH - 100, 100, 250, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = "rgba(0, 0, 0, 0.3)";
  roundRect(ctx, 20, 20, CARD_WIDTH - 40, 80, 15);
  ctx.fill();

  let guildIcon: Image | null = null;
  if (data.guildIconUrl) {
    try {
      const { buffer } = await safeFetchImage(data.guildIconUrl);
      guildIcon = await loadImage(buffer);
    } catch {}
  }

  const iconSize = 60;
  const iconX = 40;
  const iconY = 30;

  ctx.save();
  ctx.beginPath();
  ctx.arc(
    iconX + iconSize / 2,
    iconY + iconSize / 2,
    iconSize / 2,
    0,
    Math.PI * 2,
  );
  ctx.clip();

  if (guildIcon) {
    ctx.drawImage(guildIcon, iconX, iconY, iconSize, iconSize);
  } else {
    ctx.fillStyle = "#ffd43b";
    ctx.fillRect(iconX, iconY, iconSize, iconSize);
    ctx.fillStyle = "#1a1a2e";
    ctx.font = "bold 30px sans-serif";
    ctx.textAlign = "center";
    ctx.fillText(
      data.guildName.charAt(0).toUpperCase(),
      iconX + iconSize / 2,
      iconY + iconSize / 2 + 12,
    );
  }
  ctx.restore();

  ctx.strokeStyle = "#ffd43b";
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.arc(
    iconX + iconSize / 2,
    iconY + iconSize / 2,
    iconSize / 2,
    0,
    Math.PI * 2,
  );
  ctx.stroke();

  ctx.fillStyle = "#fff";
  ctx.font = "bold 28px sans-serif";
  ctx.textAlign = "left";
  ctx.fillText(data.guildName, iconX + iconSize + 20, iconY + 30);

  ctx.fillStyle = "#adb5bd";
  ctx.font = "16px sans-serif";
  ctx.fillText(`${data.currencyName} Shop`, iconX + iconSize + 20, iconY + 60);

  ctx.fillStyle = "#ffd43b";
  ctx.font = "bold 16px sans-serif";
  ctx.textAlign = "right";
  ctx.fillText(
    `Page ${data.page} / ${data.totalPages}`,
    CARD_WIDTH - 40,
    iconY + 55,
  );

  const startY = 126;
  const itemHeight = 104;
  const itemSpacing = 12;
  const maxItemsPerPage = 4;
  const startX = 40;
  const itemWidth = CARD_WIDTH - 80;

  for (let i = 0; i < Math.min(data.items.length, maxItemsPerPage); i++) {
    const item = data.items[i];
    const y = startY + i * (itemHeight + itemSpacing);

    drawShopItem(ctx, item, startX, y, itemWidth, itemHeight);
  }

  ctx.fillStyle = "#6c757d";
  ctx.font = "12px sans-serif";
  ctx.textAlign = "center";
  ctx.fillText(
    "Use /shop buy <item> to purchase",
    CARD_WIDTH / 2,
    CARD_HEIGHT - 20,
  );

  return canvas.toBuffer("image/png");
}

function drawShopItem(
  ctx: CanvasRenderingContext2D,
  item: ShopItemData,
  x: number,
  y: number,
  width: number,
  height: number,
) {
  ctx.fillStyle = "rgba(255,255,255,0.04)";
  roundRect(ctx, x, y, width, height, 12);
  ctx.fill();

  const typeColors: Record<string, string> = {
    role: "#4ade80",
    perk: "#4c6ef5",
  };
  const typeColor = typeColors[item.type] || "#ffd43b";

  ctx.strokeStyle = `${typeColor}80`;
  ctx.lineWidth = 1.5;
  roundRect(ctx, x, y, width, height, 12);
  ctx.stroke();

  const badgeWidth = 80;
  const badgeHeight = 24;
  const badgeX = x + 20;
  const badgeY = y + 20;

  ctx.fillStyle = `${typeColor}30`;
  roundRect(ctx, badgeX, badgeY, badgeWidth, badgeHeight, 8);
  ctx.fill();

  ctx.fillStyle = typeColor;
  ctx.font = "bold 12px sans-serif";
  ctx.textAlign = "center";
  const typeLabel = item.type.charAt(0).toUpperCase() + item.type.slice(1);
  ctx.fillText(
    typeLabel,
    badgeX + badgeWidth / 2,
    badgeY + badgeHeight / 2 + 4,
  );

  ctx.fillStyle = "#fff";
  ctx.font = "bold 22px sans-serif";
  ctx.textAlign = "left";
  ctx.fillText(item.name, badgeX + badgeWidth + 20, badgeY + 20);

  ctx.fillStyle = "#ffd43b";
  ctx.font = `bold 20px ${Font}`;
  ctx.textAlign = "right";
  ctx.fillText(
    item.price.toLocaleString("en-US"),
    x + width - 20,
    badgeY + 20,
  );

  ctx.fillStyle = "#adb5bd";
  ctx.font = "15px sans-serif";
  ctx.textAlign = "left";

  const maxDescWidth = width - 160;
  let desc = item.description;
  while (ctx.measureText(desc).width > maxDescWidth && desc.length > 3) {
    desc = desc.slice(0, -1);
  }
  if (desc !== item.description) {
    desc = `${desc.slice(0, -3)}...`;
  }
  ctx.fillText(desc, badgeX + badgeWidth + 20, badgeY + 50);

  if (item.type === "role" && item.roleId) {
    ctx.fillStyle = "#4ade80";
    ctx.font = `13px ${Font}`;
    ctx.fillText("Grants the item role", badgeX + badgeWidth + 20, badgeY + 78);
  } else {
    const bits = ["Unlocks a perk"];
    if (item.durationDays && item.durationDays > 0) {
      bits.push(
        item.durationDays === 1 ? "1 day" : `${item.durationDays} days`,
      );
    }
    if (item.soldOut) bits.push("Sold out");
    else if (typeof item.stockLeft === "number") {
      bits.push(`${item.stockLeft} left`);
    }
    if (item.source === "global") bits.push("Global");
    ctx.fillStyle = item.soldOut ? "#f87171" : "#8b9dc3";
    ctx.font = `13px ${Font}`;
    ctx.fillText(bits.join(" · "), badgeX + badgeWidth + 20, badgeY + 78);
  }
}
