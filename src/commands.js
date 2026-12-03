import { ChannelType, InteractionContextType, SlashCommandBuilder } from 'discord.js';

export const scribeCommand = new SlashCommandBuilder()
  .setName('scribe')
  .setDescription('Record a voice call and get a summary with key points')
  .setContexts(InteractionContextType.Guild)
  .addSubcommand((sub) =>
    sub
      .setName('start')
      .setDescription('Join a voice channel and start taking notes')
      .addChannelOption((opt) =>
        opt
          .setName('channel')
          .setDescription('Voice channel to join (defaults to the one you are in)')
          .addChannelTypes(ChannelType.GuildVoice),
      ),
  )
  .addSubcommand((sub) => sub.setName('stop').setDescription('Leave the call and post the summary'))
  .addSubcommand((sub) => sub.setName('status').setDescription('Show what EchoScribe is currently recording'))
  .addSubcommand((sub) =>
    sub
      .setName('ask')
      .setDescription('Ask a question about the current call, or a past one')
      .addStringOption((opt) =>
        opt.setName('question').setDescription('e.g. "What did we decide about the launch date?"').setRequired(true).setMaxLength(500),
      )
      .addStringOption((opt) =>
        opt.setName('call').setDescription('Which past call (defaults to the live call, or the most recent one)').setAutocomplete(true),
      ),
  )
  .addSubcommand((sub) => sub.setName('history').setDescription('List recent calls EchoScribe has summarized here'))
  .addSubcommand((sub) =>
    sub
      .setName('recap')
      .setDescription('Re-post the summary and transcript of a past call')
      .addStringOption((opt) =>
        opt.setName('call').setDescription('Which call (defaults to the most recent)').setAutocomplete(true),
      ),
  );

export const commands = [scribeCommand.toJSON()];
