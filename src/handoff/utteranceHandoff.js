class UtteranceHandoff {
  constructor({
    logger,
    enableReplyStub = false,
    openclawClient = null,
    replySpeaker = null,
    fastReplyPolicy = null,
    llmFastReplyPolicy = null,
  }) {
    this.logger = logger;
    this.enableReplyStub = enableReplyStub;
    this.openclawClient = openclawClient;
    this.replySpeaker = replySpeaker;
    this.fastReplyPolicy = fastReplyPolicy;
    this.llmFastReplyPolicy = llmFastReplyPolicy;
  }

  setReplySpeaker(replySpeaker) {
    this.replySpeaker = replySpeaker;
  }

  async handleTranscription(event) {
    this.logger.info("transcript", {
      userId: event.userId,
      username: event.username,
      transcript: event.transcript,
      utteranceMs: event.utteranceMs,
    });

    const routeDecision = this.fastReplyPolicy?.decideRoute(event.transcript) || {
      route: "openclaw",
      reason: "no-fast-policy",
    };

    const fastReplyText = this.fastReplyPolicy?.maybeBuildReply(event.transcript);
    if (fastReplyText) {
      this.logger.info("fast reply", {
        userId: event.userId,
        username: event.username,
        text: fastReplyText,
        reason: routeDecision.reason,
      });

      if (this.replySpeaker) {
        await this.replySpeaker(fastReplyText, {
          userId: event.userId,
          username: event.username,
          route: "fast-local-rule",
        });
      }
      return;
    }

    if (routeDecision.route === "ollama" && this.llmFastReplyPolicy && event.transcript) {
      const llmFastReplyText = await this.llmFastReplyPolicy.maybeBuildReply(
        event.transcript,
        event.username,
      );
      if (llmFastReplyText) {
        this.logger.info("llm fast reply", {
          userId: event.userId,
          username: event.username,
          text: llmFastReplyText,
          reason: routeDecision.reason,
        });

        if (this.replySpeaker) {
          await this.replySpeaker(llmFastReplyText, {
            userId: event.userId,
            username: event.username,
            route: "fast-local-llm",
          });
        }
        return;
      }
    }

    if (this.openclawClient && event.transcript) {
      const reply = await this.openclawClient.requestAgentReply({
        transcript: event.transcript,
        username: event.username,
      });

      if (reply.replyText) {
        this.logger.info("openclaw handoff reply", {
          userId: event.userId,
          username: event.username,
          text: reply.replyText,
          elapsedMs: reply.elapsedMs,
          reason: routeDecision.reason,
        });

        if (this.replySpeaker) {
          await this.replySpeaker(reply.replyText, {
            userId: event.userId,
            username: event.username,
            route: "openclaw",
          });
        }
        return;
      }
    } else if (event.transcript) {
      this.logger.debug("openclaw handoff skipped", {
        userId: event.userId,
        username: event.username,
        route: routeDecision.route,
        reason: routeDecision.reason,
      });
    }

    if (this.enableReplyStub && event.transcript) {
      this.logger.info("reply stub", {
        userId: event.userId,
        username: event.username,
        text: `Echo placeholder: ${event.transcript}`,
      });
    }
  }
}

module.exports = {
  UtteranceHandoff,
};
