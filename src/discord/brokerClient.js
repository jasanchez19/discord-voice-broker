const { Client, GatewayIntentBits, ChannelType } = require("discord.js");
const {
  joinVoiceChannel,
  VoiceConnectionStatus,
  entersState,
} = require("@discordjs/voice");

const { UserCaptureSession } = require("../audio/captureSession");
const { TtsPlayer } = require("../audio/ttsPlayer");

async function resolveGuild(client, config) {
  if (config.guildId) {
    return client.guilds.fetch(config.guildId);
  }

  const guilds = await client.guilds.fetch();
  for (const entry of guilds.values()) {
    const guild = await client.guilds.fetch(entry.id);
    if (guild.name === config.guildName) {
      return guild;
    }
  }

  throw new Error(`Unable to find guild named "${config.guildName}".`);
}

async function resolveVoiceChannel(guild, config) {
  if (config.voiceChannelId) {
    const channel = await guild.channels.fetch(config.voiceChannelId);
    if (!channel) {
      throw new Error(`Unable to find voice channel id "${config.voiceChannelId}".`);
    }
    return channel;
  }

  const channels = await guild.channels.fetch();
  const match = channels.find(
    (channel) =>
      channel &&
      (channel.type === ChannelType.GuildVoice || channel.type === ChannelType.GuildStageVoice) &&
      channel.name === config.voiceChannelName,
  );

  if (!match) {
    throw new Error(`Unable to find voice channel named "${config.voiceChannelName}".`);
  }

  return match;
}

class DiscordVoiceBroker {
  constructor({ config, logger, transcriber, handoff }) {
    this.config = config;
    this.logger = logger;
    this.transcriber = transcriber;
    this.handoff = handoff;
    this.client = null;
    this.connection = null;
    this.replyPlayer = null;
    this.captureSessions = new Map();
    this.selfVoiceSession = {
      activeGuildId: null,
      lastSessionId: null,
      uniqueSessionIds: new Set(),
      recentSessionIds: [],
      windowStartedAt: 0,
      warnedAboutCompetition: false,
      stoppingForCompetition: false,
    };
  }

  async start() {
    this.client = new Client({
      intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates],
    });

    this.client.once("ready", async () => {
      try {
        await this.joinConfiguredChannel();
      } catch (error) {
        this.logger.error("failed to join configured voice channel", {
          error: error.message,
        });
        process.exitCode = 1;
        await this.stop();
      }
    });

    this.client.on("error", (error) => {
      this.logger.error("discord client error", {
        error: error.message,
      });
    });

    this.client.on("raw", (packet) => {
      this.handleRawVoicePacket(packet);
    });

    await this.client.login(this.config.token);
  }

  async joinConfiguredChannel() {
    const guild = await resolveGuild(this.client, this.config);
    const voiceChannel = await resolveVoiceChannel(guild, this.config);

    this.resetSelfVoiceSessionTracker(guild.id);

    if (
      voiceChannel.type !== ChannelType.GuildVoice &&
      voiceChannel.type !== ChannelType.GuildStageVoice
    ) {
      throw new Error(`Channel "${voiceChannel.name}" is not a voice-capable channel.`);
    }

    this.connection = joinVoiceChannel({
      channelId: voiceChannel.id,
      guildId: guild.id,
      adapterCreator: guild.voiceAdapterCreator,
      selfDeaf: false,
      selfMute: false,
      daveEncryption: true,
    });

    this.connection.on("error", (error) => {
      this.logger.error("voice connection error", {
        error: error.message,
      });
    });

    await entersState(this.connection, VoiceConnectionStatus.Ready, 20_000);
    this.logger.info("voice connection ready", {
      guildId: guild.id,
      guildName: guild.name,
      channelId: voiceChannel.id,
      channelName: voiceChannel.name,
    });

    if (this.config.voiceReplyMode && this.config.voiceReplyMode !== "none") {
      this.replyPlayer = new TtsPlayer({
        logger: this.logger,
        config: this.config,
        connection: this.connection,
      });
      this.handoff?.setReplySpeaker?.((text, context) => this.replyPlayer.speak(text, context));
      this.logger.info("voice reply enabled", {
        mode: this.config.voiceReplyMode,
      });
    }

    this.connection.receiver.speaking.on("start", (userId) => {
      this.logger.info("receiver speaking start", { userId });
      this.ensureCaptureSession(userId).catch((error) => {
        this.logger.error("failed to ensure capture session", {
          userId,
          error: error.message,
        });
      });
    });

    this.connection.receiver.speaking.on("end", (userId) => {
      this.logger.info("receiver speaking end", { userId });
      const session = this.captureSessions.get(userId);
      if (session) {
        session.scheduleFinalize(this.config.packetSilenceMs);
      }
    });
  }

  resetSelfVoiceSessionTracker(guildId) {
    this.selfVoiceSession = {
      activeGuildId: guildId,
      lastSessionId: null,
      uniqueSessionIds: new Set(),
      recentSessionIds: [],
      windowStartedAt: 0,
      warnedAboutCompetition: false,
      stoppingForCompetition: false,
    };
  }

  handleRawVoicePacket(packet) {
    if (!this.client?.user || packet?.t !== "VOICE_STATE_UPDATE") {
      return;
    }

    const data = packet.d;
    if (!data || data.user_id !== this.client.user.id || !data.guild_id) {
      return;
    }

    if (!this.selfVoiceSession.activeGuildId || this.selfVoiceSession.activeGuildId !== data.guild_id) {
      this.resetSelfVoiceSessionTracker(data.guild_id);
    }

    const sessionId = data.session_id;
    if (!sessionId) {
      return;
    }

    const now = Date.now();
    if (!this.selfVoiceSession.windowStartedAt || now - this.selfVoiceSession.windowStartedAt > 15_000) {
      this.selfVoiceSession.windowStartedAt = now;
      this.selfVoiceSession.uniqueSessionIds = new Set();
      this.selfVoiceSession.recentSessionIds = [];
      this.selfVoiceSession.warnedAboutCompetition = false;
      this.selfVoiceSession.stoppingForCompetition = false;
    }

    const previousSessionId = this.selfVoiceSession.lastSessionId;
    this.selfVoiceSession.lastSessionId = sessionId;
    this.selfVoiceSession.uniqueSessionIds.add(sessionId);
    this.selfVoiceSession.recentSessionIds.push(sessionId);
    if (this.selfVoiceSession.recentSessionIds.length > 6) {
      this.selfVoiceSession.recentSessionIds.shift();
    }

    if (previousSessionId && previousSessionId !== sessionId) {
      this.logger.warn("discord self voice session id changed", {
        guildId: data.guild_id,
        channelId: data.channel_id,
        uniqueSessionIdsSeen: this.selfVoiceSession.uniqueSessionIds.size,
      });
    }

    if (
      !this.selfVoiceSession.warnedAboutCompetition &&
      this.selfVoiceSession.uniqueSessionIds.size > 1
    ) {
      this.selfVoiceSession.warnedAboutCompetition = true;
      this.logger.error("detected competing Discord gateway sessions for the bot voice state", {
        guildId: data.guild_id,
        channelId: data.channel_id,
        uniqueSessionIdsSeen: this.selfVoiceSession.uniqueSessionIds.size,
        recentSessionIds: this.selfVoiceSession.recentSessionIds.map((value) => value.slice(0, 8)),
        hint:
          "Another broker, debug script, or OpenClaw voice client is using the same bot token in voice. Run only one voice owner per bot token, or give the standalone broker its own bot token.",
      });

      if (!this.selfVoiceSession.stoppingForCompetition) {
        this.selfVoiceSession.stoppingForCompetition = true;
        this.logger.error("stopping broker because Discord voice ownership is oscillating between sessions", {
          guildId: data.guild_id,
          channelId: data.channel_id,
        });
        process.exitCode = 1;
        queueMicrotask(() => {
          this.stop().catch((error) => {
            this.logger.error("failed to stop broker after competing session detection", {
              error: error.message,
            });
          });
        });
      }
    }
  }

  async ensureCaptureSession(userId) {
    if (!this.connection) {
      return;
    }

    if (userId === this.client.user.id) {
      return;
    }

    const existing = this.captureSessions.get(userId);
    if (existing) {
      existing.start();
      return;
    }

    const user = await this.client.users.fetch(userId).catch(() => null);
    const username = user?.username || userId;

    const session = new UserCaptureSession({
      receiver: this.connection.receiver,
      userId,
      username,
      transcriber: this.transcriber,
      handoff: this.handoff,
      config: this.config,
      logger: this.logger,
      onStreamClosed: (closedUserId) => {
        const session = this.captureSessions.get(closedUserId);
        if (session && !session.isRunning()) {
          this.captureSessions.delete(closedUserId);
        }
      },
    });

    session.start();
    this.captureSessions.set(userId, session);

    this.logger.debug("capture session started", {
      userId,
      username,
    });
  }

  async stop() {
    await Promise.all(
      Array.from(this.captureSessions.values(), (session) => session.stop()),
    );
    this.captureSessions.clear();

    if (this.replyPlayer) {
      await this.replyPlayer.stop();
      this.replyPlayer = null;
    }

    if (this.connection) {
      this.connection.destroy();
      this.connection = null;
    }

    if (this.client) {
      await this.client.destroy();
      this.client = null;
    }
  }
}

module.exports = {
  DiscordVoiceBroker,
};
