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
  .addSubcommand((sub) => sub.setName('status').setDescription('Show what EchoScribe is currently recording'));

export const commands = [scribeCommand.toJSON()];
