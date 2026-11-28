import {
    SlashCommandBuilder,
    PermissionFlagsBits,
    EmbedBuilder,
    ActionRowBuilder,
    ButtonBuilder,
    ButtonStyle,
    ChannelType,
} from 'discord.js';

import db from '../database.js';

const registeredClients = new WeakSet();

// Database statements

const getOpenTicket = db.prepare(`
    SELECT * FROM tickets
    WHERE guild_id = ? AND user_id = ? AND status = 'open'
`);

const getTicketByThread = db.prepare(`
    SELECT * FROM tickets
    WHERE thread_id = ?
`);

const insertTicket = db.prepare(`
    INSERT INTO tickets (
        guild_id,
        user_id,
        thread_id,
        log_channel_id
    )
    VALUES (?, ?, ?, ?)
`);

const deleteTicketRecord = db.prepare(`
    DELETE FROM tickets
    WHERE thread_id = ? AND status = 'open'
`);

const closeTicketRecord = db.prepare(`
    UPDATE tickets
    SET
        status = 'closed',
        closed_at = CURRENT_TIMESTAMP,
        closed_by = ?
    WHERE thread_id = ? AND status = 'open'
`);

function hasStaffPermission(member) {
    return (
        member.permissions.has(PermissionFlagsBits.KickMembers) ||
        member.permissions.has(PermissionFlagsBits.ModerateMembers)
    );
}

// Send ticket logs

async function sendTicketLog(guild, logChannelId, embed) {
    try {
        const channel = await guild.channels.fetch(logChannelId);

        if (!channel?.isTextBased() || !channel.isSendable()) {
            console.error(
                `Ticket log channel ${logChannelId} is unavailable.`
            );
            return;
        }

        await channel.send({ embeds: [embed] });

    } catch (error) {
        console.error('Failed to send ticket log:', error);
    }
}

// Automatically add staff to private tickets

async function addStaffToThread(thread, guild) {
    const members = await guild.members.fetch();

    const staff = members.filter(member =>
        !member.user.bot && hasStaffPermission(member)
    );

    const results = await Promise.allSettled(
        [...staff.values()].map(member =>
            thread.members.add(member.id)
        )
    );

    const failed = results.filter(
        result => result.status === 'rejected'
    );

    if (failed.length > 0) {
        console.warn(
            `Failed to add ${failed.length} staff members to ticket ${thread.id}.`
        );
    }
}

export default {
    data: new SlashCommandBuilder()
        .setName('setup-tickets')
        .setDescription('Create the support ticket panel.')
        .setDefaultMemberPermissions(
            PermissionFlagsBits.Administrator
        )
        .addChannelOption(option =>
            option
                .setName('log-channel')
                .setDescription('Channel where ticket logs will be sent.')
                .addChannelTypes(ChannelType.GuildText)
                .setRequired(true)
        ),

    async execute(interaction) {

        // Acknowledge the interaction immediately to prevent Discord timeouts

        await interaction.deferReply({ ephemeral: true });

        if (
            !interaction.inGuild() ||
            !interaction.channel ||
            interaction.channel.type !== ChannelType.GuildText
        ) {
            return interaction.editReply({
                content: 'This command must be used in a server text channel.',
            });
        }

        const logChannel = interaction.options.getChannel(
            'log-channel',
            true
        );

        if (
            !logChannel.isTextBased() ||
            !logChannel.isSendable()
        ) {
            return interaction.editReply({
                content: 'Please select a valid text channel.',
            });
        }

        // Save configuration

        db.prepare(`
            INSERT INTO ticket_settings (
                guild_id,
                log_channel_id,
                panel_channel_id
            )
            VALUES (?, ?, ?)
                ON CONFLICT(guild_id) DO UPDATE SET
                log_channel_id = excluded.log_channel_id,
                                             panel_channel_id = excluded.panel_channel_id,
                                             updated_at = CURRENT_TIMESTAMP
        `).run(
            interaction.guildId,
            logChannel.id,
            interaction.channelId
        );

        const embed = new EmbedBuilder()
            .setTitle('🎫 Support & Review Tickets')
            .setDescription(
                'Need help or want to submit a review request to Respawn Sync?\n\nClick the button below to open a private ticket with our staff.'
            )
            .setColor(0x5865F2)
            .setFooter({
                text: 'Respawn Sync Community Tooling',
            });

        const button = new ButtonBuilder()
            .setCustomId('create_ticket_btn')
            .setLabel('Create Ticket')
            .setStyle(ButtonStyle.Primary)
            .setEmoji('📩');

        const row = new ActionRowBuilder()
            .addComponents(button);

        await interaction.channel.send({
            embeds: [embed],
            components: [row],
        });

        await interaction.editReply({
            content: `Ticket panel created successfully. Logs will be sent to ${logChannel}.`,
        });
    },
};

// Register ticket handlers

export function registerTicketHandlers(client) {
    if (registeredClients.has(client)) return;

    registeredClients.add(client);

    client.on('interactionCreate', async interaction => {
        if (!interaction.isButton()) return;

        if (
            interaction.customId !== 'create_ticket_btn' &&
            interaction.customId !== 'close_ticket_btn'
        ) {
            return;
        }

        try {
            if (interaction.customId === 'create_ticket_btn') {
                await createTicket(interaction);
            }

            if (interaction.customId === 'close_ticket_btn') {
                await closeTicket(interaction);
            }

        } catch (error) {
            console.error('Ticket handler error:', error);

            const response = {
                content: 'Something went wrong. Please contact an administrator.',
                ephemeral: true,
            };

            if (interaction.deferred || interaction.replied) {
                await interaction.followUp(response).catch(() => {});
            } else {
                await interaction.reply(response).catch(() => {});
            }
        }
    });
}

// Create ticket

async function createTicket(interaction) {
    await interaction.deferReply({
        ephemeral: true,
    });

    const { guild, user, channel } = interaction;

    if (
        !guild ||
        !channel ||
        channel.type !== ChannelType.GuildText
    ) {
        return interaction.editReply(
            'Tickets can only be opened from a server text channel.'
        );
    }

    // Get server ticket configuration

    const settings = db.prepare(`
        SELECT log_channel_id
        FROM ticket_settings
        WHERE guild_id = ?
    `).get(guild.id);

    if (!settings) {
        return interaction.editReply(
            'Tickets have not been configured yet. Ask an administrator to run /setup-tickets.'
        );
    }

    // Prevent duplicate tickets

    const existing = getOpenTicket.get(
        guild.id,
        user.id
    );

    if (existing) {
        return interaction.editReply(
            `You already have an open ticket: <#${existing.thread_id}>`
        );
    }

    // Check bot permissions

    const botMember = guild.members.me;
    const permissions = botMember?.permissionsIn(channel);

    if (
        !permissions?.has(PermissionFlagsBits.CreatePrivateThreads) ||
        !permissions?.has(PermissionFlagsBits.ManageThreads) ||
        !permissions?.has(PermissionFlagsBits.SendMessagesInThreads)
    ) {
        return interaction.editReply(
            'I am missing permissions to create or manage private threads in this channel.'
        );
    }

    let thread;

    try {
        // Create private thread

        thread = await channel.threads.create({
            name: `ticket-${user.username}`.slice(0, 100),
            autoArchiveDuration: 1440,
            type: ChannelType.PrivateThread,
            invitable: false,
            reason: `Support ticket opened by ${user.tag}`,
        });

        // Add ticket creator

        await thread.members.add(user.id);

        // Automatically add staff

        await addStaffToThread(thread, guild);

        // Save ticket to database

        try {
            insertTicket.run(
                guild.id,
                user.id,
                thread.id,
                settings.log_channel_id
            );

        } catch (error) {
            if (error.code === 'SQLITE_CONSTRAINT_UNIQUE') {
                await thread.setArchived(true).catch(() => {});

                const latest = getOpenTicket.get(
                    guild.id,
                    user.id
                );

                return interaction.editReply(
                    latest
                        ? `You already have an open ticket: <#${latest.thread_id}>`
                        : 'A ticket was just created. Please try again.'
                );
            }

            throw error;
        }

        // Ticket welcome embed

        const ticketEmbed = new EmbedBuilder()
            .setTitle('🎟️ Ticket Opened')
            .setDescription(
                `Hello ${user}, thanks for reaching out!\n\nA member of the Respawn Sync team will be with you shortly.\n\nUse the button below to close this ticket when you're finished.`
            )
            .setColor(0x2F3136)
            .setTimestamp();

        const closeButton = new ButtonBuilder()
            .setCustomId('close_ticket_btn')
            .setLabel('Close Ticket')
            .setStyle(ButtonStyle.Danger)
            .setEmoji('🔒');

        const row = new ActionRowBuilder()
            .addComponents(closeButton);

        await thread.send({
            embeds: [ticketEmbed],
            components: [row],
        });

        // Log ticket creation

        const logEmbed = new EmbedBuilder()
            .setTitle('🎫 Ticket Created')
            .setColor(0x57F287)
            .addFields(
                {
                    name: 'Member',
                    value: `${user.tag} (<@${user.id}>)`,
                    inline: true,
                },
                {
                    name: 'Ticket',
                    value: `<#${thread.id}>`,
                    inline: true,
                },
                {
                    name: 'Ticket ID',
                    value: thread.id,
                    inline: false,
                }
            )
            .setTimestamp();

        await sendTicketLog(
            guild,
            settings.log_channel_id,
            logEmbed
        );

        await interaction.editReply(
            `Your ticket has been created successfully: ${thread}`
        );

    } catch (error) {
        console.error('Failed to create ticket:', error);

        if (thread) {
            deleteTicketRecord.run(thread.id);

            await thread.setArchived(true).catch(() => {});
        }

        throw error;
    }
}

// Close ticket

async function closeTicket(interaction) {
    const thread = interaction.channel;

    if (
        !thread?.isThread() ||
        !interaction.guild
    ) {
        return interaction.reply({
            content: 'This ticket can only be closed from inside its thread.',
            ephemeral: true,
        });
    }

    // Find ticket record

    const ticket = getTicketByThread.get(thread.id);

    if (!ticket || ticket.status !== 'open') {
        return interaction.reply({
            content: 'This ticket is already closed or is not registered.',
            ephemeral: true,
        });
    }

    // Check permissions

    const member = await interaction.guild.members.fetch(
        interaction.user.id
    );

    const isCreator = ticket.user_id === interaction.user.id;
    const isStaff = hasStaffPermission(member);

    if (!isCreator && !isStaff) {
        return interaction.reply({
            content: 'Only the ticket creator or authorised staff can close this ticket.',
            ephemeral: true,
        });
    }

    await interaction.deferReply({
        ephemeral: true,
    });

    // Lock and archive thread

    await thread.setLocked(
        true,
        `Ticket closed by ${interaction.user.tag}`
    );

    await thread.setArchived(
        true,
        `Ticket closed by ${interaction.user.tag}`
    );

    // Update database

    closeTicketRecord.run(
        interaction.user.id,
        thread.id
    );

    // Create closing log

    const logEmbed = new EmbedBuilder()
        .setTitle('🔒 Ticket Closed')
        .setColor(0xED4245)
        .addFields(
            {
                name: 'Ticket Creator',
                value: `<@${ticket.user_id}>`,
                inline: true,
            },
            {
                name: 'Closed By',
                value: `${interaction.user.tag} (<@${interaction.user.id}>)`,
                inline: true,
            },
            {
                name: 'Ticket ID',
                value: thread.id,
                inline: false,
            }
        )
        .setTimestamp();

    await sendTicketLog(
        interaction.guild,
        ticket.log_channel_id,
        logEmbed
    );

    await interaction.editReply(
        'Ticket closed successfully.'
    );
}

// great work Ini, I will put this in the main project now