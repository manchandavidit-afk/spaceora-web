"use strict";

const express = require("express");
const path = require("node:path");

const app = express();
const PORT = Number.parseInt(process.env.PORT || "3000", 10);
const INDEX_PATH = path.join(__dirname, "index.html");

app.disable("x-powered-by");

app.use((req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  next();
});

app.use(express.json({ limit: "12kb" }));

const allowedCategories = new Set([
  "Technical support",
  "Sales & plan advice",
  "Billing",
  "Other"
]);

const allowedPlans = new Set([
  "Not sure yet",
  "Comet",
  "Nebula",
  "Galaxy"
]);

const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const ticketRequests = new Map();
const RATE_WINDOW_MS = 60 * 1000;
const MAX_REQUESTS_PER_WINDOW = 5;

function cleanString(value) {
  return typeof value === "string" ? value.trim() : "";
}

function ticketRateLimit(req, res, next) {
  const now = Date.now();
  const clientKey = req.ip || req.socket.remoteAddress || "unknown";
  const current = ticketRequests.get(clientKey);

  if (!current || now - current.startedAt >= RATE_WINDOW_MS) {
    ticketRequests.set(clientKey, { startedAt: now, count: 1 });
  } else if (current.count >= MAX_REQUESTS_PER_WINDOW) {
    const retryAfterSeconds = Math.ceil(
      (RATE_WINDOW_MS - (now - current.startedAt)) / 1000
    );

    res.setHeader("Retry-After", String(retryAfterSeconds));
    return res.status(429).json({
      error: "Too many requests. Please wait a minute and try again."
    });
  } else {
    current.count += 1;
  }

  if (ticketRequests.size > 1000) {
    for (const [key, record] of ticketRequests) {
      if (now - record.startedAt >= RATE_WINDOW_MS) {
        ticketRequests.delete(key);
      }
    }
  }

  next();
}

app.post("/api/tickets", ticketRateLimit, async (req, res) => {
  const body = req.body && typeof req.body === "object" ? req.body : {};

  // Quietly accept likely bot submissions without forwarding them.
  if (cleanString(body.website)) {
    return res.status(202).json({ ok: true });
  }

  const name = cleanString(body.name);
  const email = cleanString(body.email);
  const category = cleanString(body.category);
  const plan = cleanString(body.plan) || "Not sure yet";
  const minecraftVersion = cleanString(body.minecraftVersion);
  const message = cleanString(body.message);

  if (name.length < 2 || name.length > 80) {
    return res.status(400).json({ error: "Enter a name between 2 and 80 characters." });
  }

  if (email.length > 120 || !emailPattern.test(email)) {
    return res.status(400).json({ error: "Enter a valid email address." });
  }

  if (!allowedCategories.has(category)) {
    return res.status(400).json({ error: "Choose a valid ticket category." });
  }

  if (!allowedPlans.has(plan)) {
    return res.status(400).json({ error: "Choose a valid plan." });
  }

  if (minecraftVersion.length > 40) {
    return res.status(400).json({ error: "Minecraft version must be 40 characters or fewer." });
  }

  if (message.length < 10 || message.length > 1500) {
    return res.status(400).json({
      error: "Your message must be between 10 and 1500 characters."
    });
  }

  const webhookUrl = process.env.DISCORD_TICKET_WEBHOOK_URL;

  if (!webhookUrl) {
    return res.status(503).json({
      error: "Ticket delivery is not configured yet."
    });
  }

  let parsedWebhookUrl;

  try {
    parsedWebhookUrl = new URL(webhookUrl);
  } catch (_error) {
    return res.status(503).json({
      error: "Ticket delivery is not configured correctly."
    });
  }

  const allowedWebhookHosts = new Set([
    "discord.com",
    "discordapp.com",
    "canary.discord.com",
    "ptb.discord.com"
  ]);

  if (
    parsedWebhookUrl.protocol !== "https:" ||
    !allowedWebhookHosts.has(parsedWebhookUrl.hostname)
  ) {
    return res.status(503).json({
      error: "Ticket delivery is not configured correctly."
    });
  }

  const payload = {
    embeds: [
      {
        title: "New Spaceora ticket request",
        description: message,
        color: 0xa77bff,
        fields: [
          { name: "Name", value: name, inline: true },
          { name: "Email", value: email, inline: true },
          { name: "Category", value: category, inline: true },
          { name: "Plan", value: plan, inline: true },
          {
            name: "Minecraft version",
            value: minecraftVersion || "Not provided",
            inline: true
          }
        ],
        footer: { text: "Spaceora website ticket form" },
        timestamp: new Date().toISOString()
      }
    ],
    allowed_mentions: { parse: [] }
  };

  try {
    const discordResponse = await fetch(webhookUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(10000)
    });

    if (!discordResponse.ok) {
      console.error(`Discord ticket webhook returned HTTP ${discordResponse.status}.`);
      return res.status(502).json({
        error: "We couldn't deliver your ticket. Please try again or contact us on Discord."
      });
    }

    return res.status(201).json({ ok: true });
  } catch (_error) {
    console.error("Failed to deliver a Spaceora ticket to Discord.");
    return res.status(502).json({
      error: "We couldn't deliver your ticket. Please try again or contact us on Discord."
    });
  }
});

app.get("/health", (_req, res) => {
  res.json({ ok: true });
});

app.get("/", (_req, res) => {
  res.sendFile(INDEX_PATH);
});

app.get("/index.html", (_req, res) => {
  res.sendFile(INDEX_PATH);
});

app.get("/favicon.ico", (_req, res) => {
  res.status(204).end();
});

app.use((_req, res) => {
  res.status(404).json({ error: "Not found." });
});

app.listen(PORT, "0.0.0.0", () => {
  console.log(`Spaceora is running on http://localhost:${PORT}`);
});
