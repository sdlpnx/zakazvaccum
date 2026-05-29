require("dotenv").config();

const fs = require("node:fs");
const path = require("node:path");

const {
  ActionRowBuilder,
  AttachmentBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  Client,
  EmbedBuilder,
  Events,
  GatewayIntentBits,
  ModalBuilder,
  OverwriteType,
  Partials,
  PermissionsBitField,
  SlashCommandBuilder,
  StringSelectMenuBuilder,
  TextInputBuilder,
  TextInputStyle,
} = require("discord.js");
const transcripts = require("discord-html-transcripts");

const {
  ORDER_QUESTIONS,
  ORDER_TYPES,
  STATUS_OPTIONS,
  TICKET_STATUSES,
} = require("./constants");
const {
  createTicket,
  ensureStorage,
  getGuildConfig,
  getTicketByChannelId,
  listTickets,
  nextTicketNumber,
  updateTicket,
  upsertGuildConfig,
} = require("./storage");

const DISCORD_TOKEN = process.env.DISCORD_TOKEN;
const GUILD_ID = process.env.GUILD_ID;
const BANNER_ASSETS = {
  order_panel: { path: path.join(__dirname, "..", "zakaz.png"), fileName: "zakaz.png" },
};

if (!DISCORD_TOKEN) {
  throw new Error("Переменная DISCORD_TOKEN не задана в .env");
}

ensureStorage();

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
  ],
  partials: [Partials.Channel],
});

const commands = [
  new SlashCommandBuilder()
    .setName("setup-roles")
    .setDescription("Назначить роли стаффа для доступа к тикетам")
    .addRoleOption((option) =>
      option.setName("admin_role").setDescription("Роль администратора").setRequired(false),
    )
    .addRoleOption((option) =>
      option.setName("manager_role").setDescription("Роль менеджера").setRequired(false),
    )
    .addRoleOption((option) =>
      option.setName("editor_role").setDescription("Роль монтажёра").setRequired(false),
    ),
  new SlashCommandBuilder()
    .setName("send-panel")
    .setDescription("Отправить панель создания заказа в канал #создать-заказ"),
  new SlashCommandBuilder()
    .setName("order")
    .setDescription("Создать новый заказ без кнопки")
    .addStringOption((option) =>
      option
        .setName("type")
        .setDescription("Тип обращения")
        .setRequired(true)
        .addChoices(
          { name: "🎬 Эдит", value: "edit" },
          { name: "🎮 Мувик", value: "movie" },
          { name: "❓ Вопрос", value: "question" },
        ),
    ),
  new SlashCommandBuilder().setName("status").setDescription("Показать статус текущего заказа"),
  new SlashCommandBuilder()
    .setName("assign")
    .setDescription("Назначить монтажёра на тикет")
    .addUserOption((option) =>
      option.setName("user").setDescription("Пользователь для назначения").setRequired(true),
    ),
  new SlashCommandBuilder()
    .setName("setprice")
    .setDescription("Установить цену заказа")
    .addIntegerOption((option) =>
      option.setName("amount").setDescription("Полная стоимость заказа").setRequired(true),
    )
    .addIntegerOption((option) =>
      option
        .setName("prepayment_percent")
        .setDescription("Размер предоплаты в процентах")
        .setRequired(false),
    )
    .addStringOption((option) =>
      option
        .setName("method")
        .setDescription("Способ оплаты: карта / СБП / ЮMoney / Boosty / другое")
        .setRequired(false),
    ),
  new SlashCommandBuilder()
    .setName("ticket-status")
    .setDescription("Изменить статус заказа")
    .addStringOption((option) => {
      option.setName("status").setDescription("Новый статус").setRequired(true);
      for (const item of STATUS_OPTIONS) {
        option.addChoices({ name: item.description, value: item.value });
      }
      return option;
    }),
  new SlashCommandBuilder()
    .setName("payment-confirm")
    .setDescription("Подтвердить оплату заказа"),
  new SlashCommandBuilder()
    .setName("revision")
    .setDescription("Отметить правку по заказу")
    .addBooleanOption((option) =>
      option
        .setName("paid")
        .setDescription("Это платная правка?")
        .setRequired(false),
    ),
  new SlashCommandBuilder()
    .setName("deliver")
    .setDescription("Отправить клиенту сообщение о готовом заказе")
    .addStringOption((option) =>
      option
        .setName("link")
        .setDescription("Ссылка на файл или облако")
        .setRequired(true),
    )
    .addStringOption((option) =>
      option.setName("note").setDescription("Дополнительный комментарий").setRequired(false),
    ),
  new SlashCommandBuilder()
    .setName("close")
    .setDescription("Закрыть тикет")
    .addStringOption((option) =>
      option.setName("reason").setDescription("Причина закрытия").setRequired(false),
    ),
  new SlashCommandBuilder().setName("archive").setDescription("Архивировать тикет"),
  new SlashCommandBuilder().setName("transcript").setDescription("Выгрузить лог текущего тикета"),
].map((command) => command.toJSON());

function sanitizeChannelPart(text) {
  return String(text || "user")
    .toLowerCase()
    .replace(/<@!?(\d+)>/g, "user-$1")
    .replace(/[^a-zа-я0-9]+/gi, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40) || "user";
}

function getQuestionSet(type) {
  return ORDER_QUESTIONS[type] || ORDER_QUESTIONS.edit;
}

function chunkQuestions(questions, size = 5) {
  const chunks = [];
  for (let index = 0; index < questions.length; index += size) {
    chunks.push(questions.slice(index, index + size));
  }
  return chunks;
}

function getQuestionSteps(type) {
  return [getQuestionSet(type)];
}

function getStaffRoleIds(config) {
  const ids = new Set();
  for (const key of ["adminRoleIds", "managerRoleIds", "editorRoleIds"]) {
    for (const id of config?.[key] || []) {
      ids.add(id);
    }
  }
  return [...ids];
}

function isStaffMember(member, config) {
  if (!member) {
    return false;
  }

  if (member.permissions?.has(PermissionsBitField.Flags.Administrator)) {
    return true;
  }

  const staffRoleIds = getStaffRoleIds(config);
  return member.roles?.cache?.some((role) => staffRoleIds.includes(role.id)) || false;
}

function formatAnswer(value) {
  if (!value) {
    return "Не указано";
  }
  return String(value).slice(0, 1024);
}

function formatMoney(amount) {
  if (!amount && amount !== 0) {
    return "Не указано";
  }
  return `${Number(amount).toLocaleString("ru-RU")}₽`;
}

function getStatusLabel(statusKey) {
  return TICKET_STATUSES[statusKey]?.label || statusKey;
}

function getQuestionInputStyle(questionKey) {
  const shortFields = new Set(["duration", "format", "music", "style", "deadline", "budget", "title", "theme", "contacts"]);
  return shortFields.has(questionKey) ? TextInputStyle.Short : TextInputStyle.Paragraph;
}

function decoratePayloadWithBanner(payload, bannerKey) {
  if (!payload || typeof payload !== "object" || !Array.isArray(payload.embeds) || !payload.embeds.length) {
    return payload;
  }

  if (!bannerKey || !BANNER_ASSETS[bannerKey]) {
    return payload;
  }

  const banner = BANNER_ASSETS[bannerKey];
  if (!fs.existsSync(banner.path)) {
    return payload;
  }

  const nextPayload = { ...payload };
  const existingFiles = Array.isArray(nextPayload.files)
    ? [...nextPayload.files]
    : nextPayload.files
      ? [nextPayload.files]
      : [];

  const hasBannerAlready = existingFiles.some((file) => {
    if (typeof file === "string") {
      return path.basename(file) === banner.fileName;
    }

    if (file instanceof AttachmentBuilder) {
      return file.name === banner.fileName;
    }

    return file?.name === banner.fileName;
  });

  if (!hasBannerAlready) {
    existingFiles.push(new AttachmentBuilder(banner.path, { name: banner.fileName }));
  }

  nextPayload.files = existingFiles;
  nextPayload.embeds = nextPayload.embeds.map((embed, index) => {
    const builder = embed instanceof EmbedBuilder ? EmbedBuilder.from(embed.toJSON()) : EmbedBuilder.from(embed);
    if (index === 0) {
      builder.setImage(`attachment://${banner.fileName}`);
    }
    return builder;
  });

  return nextPayload;
}

async function sendBotMessage(target, payload, options = {}) {
  return target.send(decoratePayloadWithBanner(payload, options.bannerKey));
}

async function replyToInteraction(interaction, payload, options = {}) {
  return interaction.reply(decoratePayloadWithBanner(payload, options.bannerKey));
}

async function updateInteraction(interaction, payload, options = {}) {
  return interaction.update(decoratePayloadWithBanner(payload, options.bannerKey));
}

async function editInteractionReply(interaction, payload, options = {}) {
  return interaction.editReply(decoratePayloadWithBanner(payload, options.bannerKey));
}

async function followUpInteraction(interaction, payload, options = {}) {
  return interaction.followUp(decoratePayloadWithBanner(payload, options.bannerKey));
}

function buildOrderPanel() {
  const embed = new EmbedBuilder()
    .setColor(0x111827)
    .setTitle("VACUUM | Создание заказа")
    .setDescription(
      [
        "Хочешь заказать эдит, мувик или просто задать вопрос?",
        "Нажми на кнопку ниже, бот создаст приватный тикет и начнёт анкету.",
      ].join("\n"),
    );

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId("create_ticket:edit").setLabel("🎬 Заказать эдит").setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId("create_ticket:movie").setLabel("🎮 Заказать мувик").setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId("create_ticket:question").setLabel("❓ Задать вопрос").setStyle(ButtonStyle.Secondary),
  );

  return { embeds: [embed], components: [row] };
}

async function publishTemplateInConfiguredChannel(interaction, configChannelId, payload, label, bannerKey) {
  const config = getGuildConfig(interaction.guildId);
  const memberIsStaff = isStaffMember(interaction.member, config);

  if (memberIsStaff && configChannelId && interaction.channelId === configChannelId) {
    await sendBotMessage(interaction.channel, payload, { bannerKey });
    await replyToInteraction(interaction, {
      content: `${label} опубликован в этот канал.`,
      ephemeral: true,
    });
    return true;
  }

  const replyPayload = {
    ...payload,
    ephemeral: true,
  };

  if (memberIsStaff && configChannelId) {
    replyPayload.content = `Предпросмотр ${label.toLowerCase()} ниже. Чтобы опубликовать его, выполните команду в канале <#${configChannelId}>.`;
  }

  await replyToInteraction(interaction, replyPayload, { bannerKey });
  return false;
}

function buildStatusEmbed(ticket) {
  const type = ORDER_TYPES[ticket.type]?.label || ticket.type;
  const fields = [
    { name: "Клиент", value: `<@${ticket.ownerId}>`, inline: true },
    { name: "Тип", value: type, inline: true },
    { name: "Статус", value: getStatusLabel(ticket.status), inline: true },
    {
      name: "Исполнитель",
      value: ticket.assignedEditorId ? `<@${ticket.assignedEditorId}>` : "Не назначен",
      inline: true,
    },
    {
      name: "Менеджер",
      value: ticket.claimedBy ? `<@${ticket.claimedBy}>` : "Не назначен",
      inline: true,
    },
    {
      name: "Цена",
      value: ticket.price?.amount ? formatMoney(ticket.price.amount) : "Не указана",
      inline: true,
    },
    {
      name: "Предоплата",
      value: ticket.price?.prepaymentAmount ? formatMoney(ticket.price.prepaymentAmount) : "Не указана",
      inline: true,
    },
    {
      name: "Правки",
      value: `${ticket.revisionsUsed || 0}/${ticket.freeRevisions || 2}`,
      inline: true,
    },
  ];

  const deadline = ticket.answers?.deadline;
  if (deadline) {
    fields.push({ name: "Срок", value: formatAnswer(deadline), inline: true });
  }

  return new EmbedBuilder()
    .setColor(0x16a34a)
    .setTitle(`Статус заказа ${ticket.ticketCode}`)
    .setDescription("Это сообщение обновляется ботом автоматически.")
    .addFields(fields)
    .setFooter({ text: `Создан: ${new Date(ticket.createdAt).toLocaleString("ru-RU")}` });
}

function buildSummaryEmbed(ticket) {
  const answers = ticket.answers || {};
  const type = ORDER_TYPES[ticket.type]?.label || ticket.type;

  const embed = new EmbedBuilder()
    .setColor(0xdc2626)
    .setTitle("🎫 Новый заказ")
    .setDescription(`Клиент: <@${ticket.ownerId}>`)
    .addFields(
      { name: "Тип", value: type, inline: true },
      { name: "Что нужно смонтировать", value: formatAnswer(answers.what || answers.subject), inline: false },
      { name: "Музыка", value: formatAnswer(answers.music), inline: true },
      { name: "Длительность", value: formatAnswer(answers.duration), inline: true },
      { name: "Примеры / дополнительные пожелания", value: formatAnswer(answers.references || answers.extra || answers.contacts), inline: false },
      { name: "Ссылка на материал", value: formatAnswer(answers.material), inline: false },
    );

  return embed;
}

function buildConfirmationRow() {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId("ticket_confirm").setLabel("✅ Всё верно").setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId("ticket_restart").setLabel("✏️ Изменить").setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId("ticket_cancel").setLabel("❌ Отменить заказ").setStyle(ButtonStyle.Danger),
  );
}

function buildFormPrompt(ticket) {
  const steps = getQuestionSteps(ticket.type);
  const currentStep = steps[ticket.formStep] || [];

  const embed = new EmbedBuilder()
    .setColor(0x0891b2)
    .setTitle("Анкета заказа")
    .setDescription(currentStep.map((question, index) => `${index + 1}. ${question.label}`).join("\n"));

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId("ticket_form_open")
      .setLabel("📝 Открыть анкету")
      .setStyle(ButtonStyle.Primary),
  );

  return { embeds: [embed], components: [row] };
}

function buildOrderStepModal(ticket) {
  const steps = getQuestionSteps(ticket.type);
  const currentStep = steps[ticket.formStep] || [];

  const modal = new ModalBuilder()
    .setCustomId("modal_ticket_form")
    .setTitle("Анкета заказа");

  for (const question of currentStep) {
    const input = new TextInputBuilder()
      .setCustomId(question.key)
      .setLabel(question.label.slice(0, 45))
      .setStyle(getQuestionInputStyle(question.key))
      .setRequired(true);

    modal.addComponents(new ActionRowBuilder().addComponents(input));
  }

  return modal;
}

function buildStaffControlRows() {
  const rowOne = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId("staff_claim").setLabel("👤 Взять заказ").setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId("staff_assign").setLabel("🎬 Назначить монтажёра").setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId("staff_set_price").setLabel("💰 Выставить цену").setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId("staff_send_invoice").setLabel("🧾 Выставить счёт").setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId("staff_status").setLabel("📌 Изменить статус").setStyle(ButtonStyle.Secondary),
  );

  const rowTwo = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId("staff_payment_confirm").setLabel("✅ Оплата получена").setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId("staff_close").setLabel("🔒 Закрыть тикет").setStyle(ButtonStyle.Danger),
    new ButtonBuilder().setCustomId("staff_archive").setLabel("📁 Архивировать").setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId("staff_transcript").setLabel("📄 Скачать лог").setStyle(ButtonStyle.Secondary),
  );

  return [rowOne, rowTwo];
}

function buildClientReviewRow() {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId("client_accept").setLabel("✅ Принять работу").setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId("client_revision").setLabel("✏️ Нужны правки").setStyle(ButtonStyle.Secondary),
  );
}

async function registerCommands() {
  if (GUILD_ID) {
    const guild = await client.guilds.fetch(GUILD_ID);
    await guild.commands.set(commands);
    console.log(`Slash-команды зарегистрированы для сервера ${guild.name}`);
    return;
  }

  const guilds = await client.guilds.fetch();
  for (const [, guildData] of guilds) {
    const guild = await client.guilds.fetch(guildData.id);
    await guild.commands.set(commands);
    console.log(`Slash-команды зарегистрированы для сервера ${guild.name}`);
  }
}

function buildPermissionOverwrites(guild, ownerId, config) {
  const overwrites = [
    {
      id: guild.roles.everyone.id,
      type: OverwriteType.Role,
      deny: [PermissionsBitField.Flags.ViewChannel],
    },
    {
      id: client.user.id,
      type: OverwriteType.Member,
      allow: [
        PermissionsBitField.Flags.ViewChannel,
        PermissionsBitField.Flags.SendMessages,
        PermissionsBitField.Flags.ReadMessageHistory,
        PermissionsBitField.Flags.ManageChannels,
        PermissionsBitField.Flags.ManageMessages,
        PermissionsBitField.Flags.AttachFiles,
        PermissionsBitField.Flags.EmbedLinks,
      ],
    },
    {
      id: ownerId,
      type: OverwriteType.Member,
      allow: [
        PermissionsBitField.Flags.ViewChannel,
        PermissionsBitField.Flags.SendMessages,
        PermissionsBitField.Flags.ReadMessageHistory,
        PermissionsBitField.Flags.AttachFiles,
        PermissionsBitField.Flags.EmbedLinks,
      ],
    },
  ];

  for (const roleId of getStaffRoleIds(config)) {
    overwrites.push({
      id: roleId,
      type: OverwriteType.Role,
      allow: [
        PermissionsBitField.Flags.ViewChannel,
        PermissionsBitField.Flags.SendMessages,
        PermissionsBitField.Flags.ReadMessageHistory,
        PermissionsBitField.Flags.AttachFiles,
        PermissionsBitField.Flags.EmbedLinks,
        PermissionsBitField.Flags.ManageMessages,
      ],
    });
  }

  return overwrites;
}

async function createTicketChannel(guild, member, type, sourceLabel) {
  const config = getGuildConfig(guild.id);

  if (!config?.ticketsCategoryId) {
    throw new Error("Укажите ticketsCategoryId в файле config/guild-config.json, чтобы бот знал, где создавать тикеты.");
  }

  const count = nextTicketNumber(guild.id);
  const padded = String(count).padStart(3, "0");
  const ticketCode = `ticket-${padded}`;
  const baseName = ORDER_TYPES[type]?.channelPrefix || "ticket";
  const channelName = `${baseName}-${sanitizeChannelPart(member.user.username)}`;

  const channel = await guild.channels.create({
    name: channelName,
    type: ChannelType.GuildText,
    parent: config.ticketsCategoryId,
    permissionOverwrites: buildPermissionOverwrites(guild, member.id, config),
    topic: `${ticketCode} | ${type} | owner:${member.id}`,
  });

  const ticket = createTicket({
    guildId: guild.id,
    channelId: channel.id,
    ticketCode,
    ownerId: member.id,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    type,
    status: "awaiting_review",
    sourceLabel,
    answers: {},
    formStep: 0,
    formActive: true,
    awaitingConfirmation: false,
    freeRevisions: 2,
    revisionsUsed: 0,
    closed: false,
    archived: false,
  });

  const introEmbed = new EmbedBuilder()
    .setColor(0x0f766e)
    .setTitle(`${ORDER_TYPES[type]?.emoji || "🎫"} ${ORDER_TYPES[type]?.label || "Заказ"} создан`)
    .setDescription(
      [
        `Привет, <@${member.id}>. Это приватный тикет ${ticketCode}.`,
        "Сейчас бот по очереди соберёт ТЗ по заказу. Можно отвечать обычными сообщениями и прикладывать ссылки/файлы.",
      ].join("\n"),
    );

  await sendBotMessage(channel, { embeds: [introEmbed] });
  await sendOrUpdateFormPrompt(channel, ticket);

  return { channel, ticket };
}

async function sendOrUpdateFormPrompt(channel, ticket) {
  const payload = buildFormPrompt(ticket);
  let formMessage = null;

  if (ticket.formMessageId) {
    formMessage = await channel.messages.fetch(ticket.formMessageId).catch(() => null);
  }

  if (formMessage) {
    await formMessage.edit(payload);
    return formMessage;
  }

  const message = await sendBotMessage(channel, payload);
  updateTicket(channel.id, { formMessageId: message.id });
  return message;
}

async function sendSummary(channel, ticket) {
  if (ticket.formMessageId) {
    const formMessage = await channel.messages.fetch(ticket.formMessageId).catch(() => null);
    if (formMessage) {
      await formMessage.edit({
        embeds: [
          new EmbedBuilder()
            .setColor(0x0f766e)
            .setTitle("Анкета заполнена")
            .setDescription("Анкета заполнена. Ниже появилось summary заказа."),
        ],
        components: [],
      });
    }
  }

  const freshTicket = getTicketByChannelId(channel.id);
  const message = await sendBotMessage(channel, {
    content: `<@${freshTicket.ownerId}>, проверьте, всё ли верно:`,
    embeds: [buildSummaryEmbed(freshTicket)],
    components: [buildConfirmationRow()],
  });

  updateTicket(channel.id, {
    formActive: false,
    awaitingConfirmation: true,
    summaryMessageId: message.id,
  });
}

async function ensureStatusMessage(channel, ticket) {
  let statusMessage = null;
  if (ticket.statusMessageId) {
    try {
      statusMessage = await channel.messages.fetch(ticket.statusMessageId);
    } catch (_error) {
      statusMessage = null;
    }
  }

  if (statusMessage) {
    await statusMessage.edit({ embeds: [buildStatusEmbed(ticket)] });
    return statusMessage;
  }

  const newMessage = await sendBotMessage(channel, { embeds: [buildStatusEmbed(ticket)] });
  try {
    await newMessage.pin();
  } catch (_error) {
    // ignore pin failures
  }

  updateTicket(channel.id, { statusMessageId: newMessage.id });
  return newMessage;
}

async function announceStaffPanel(channel, ticket, actorId) {
  const config = getGuildConfig(ticket.guildId);
  const roleMentions = getStaffRoleIds(config).map((id) => `<@&${id}>`);
  const staffPing = roleMentions.length ? roleMentions.join(" ") : "@here";

  await sendBotMessage(channel, {
    content: `${staffPing}\nНовый заказ от <@${ticket.ownerId}>. Нужно назначить исполнителя.${actorId ? ` Подтвердил: <@${actorId}>.` : ""}`,
    components: buildStaffControlRows(),
  });
}

async function updateTicketStatus(channel, ticket, status, changedById, note) {
  const updated = updateTicket(channel.id, { status });
  await ensureStatusMessage(channel, updated);

  const embed = new EmbedBuilder()
    .setColor(0x22c55e)
    .setTitle("Статус обновлён")
    .setDescription(getStatusLabel(status))
    .addFields({ name: "Изменил", value: `<@${changedById}>`, inline: true });

  if (note) {
    embed.addFields({ name: "Комментарий", value: formatAnswer(note), inline: false });
  }

  await sendBotMessage(channel, { embeds: [embed] });
  return updated;
}

async function sendInvoice(channel, ticket, actorId) {
  if (!ticket.price?.amount) {
    throw new Error("Сначала укажите цену заказа.");
  }

  const embed = new EmbedBuilder()
    .setColor(0x7c3aed)
    .setTitle("💳 Оплата заказа")
    .setDescription("После оплаты отправьте чек в этот тикет.")
    .addFields(
      { name: "Сумма", value: formatMoney(ticket.price.amount), inline: true },
      { name: "Предоплата", value: formatMoney(ticket.price.prepaymentAmount || ticket.price.amount), inline: true },
      { name: "Способ оплаты", value: ticket.price.method || "Уточняется", inline: true },
    )
    .setFooter({ text: `Счёт выставил: ${actorId}` });

  await sendBotMessage(channel, { content: `<@${ticket.ownerId}>`, embeds: [embed] });

  return updateTicketStatus(channel, ticket, "awaiting_payment", actorId, "Клиенту отправлен счёт.");
}

async function generateTranscript(channel, ticket) {
  return transcripts.createTranscript(channel, {
    filename: `${ticket.ticketCode}.html`,
    poweredBy: false,
    saveImages: true,
  });
}

async function sendTranscriptToLog(channel, ticket, actorId, reason) {
  const config = getGuildConfig(ticket.guildId);
  if (!config?.ticketsLogChannelId) {
    return null;
  }

  const logChannel = await channel.guild.channels.fetch(config.ticketsLogChannelId).catch(() => null);
  if (!logChannel) {
    return null;
  }

  const attachment = await generateTranscript(channel, ticket);
  const embed = new EmbedBuilder()
    .setColor(0x334155)
    .setTitle(`Лог тикета ${ticket.ticketCode}`)
    .setDescription(`Клиент: <@${ticket.ownerId}>`)
    .addFields(
      { name: "Тип", value: ORDER_TYPES[ticket.type]?.label || ticket.type, inline: true },
      { name: "Статус", value: getStatusLabel(ticket.status), inline: true },
      { name: "Действие", value: reason || "Лог выгружен", inline: true },
      { name: "Инициатор", value: actorId ? `<@${actorId}>` : "Система", inline: true },
    );

  await sendBotMessage(logChannel, { embeds: [embed], files: [attachment] });
  return attachment;
}

async function archiveTicketChannel(channel, ticket, actorId, reason) {
  const config = getGuildConfig(ticket.guildId);
  await sendTranscriptToLog(channel, ticket, actorId, reason || "Тикет архивирован");

  const overwrites = buildPermissionOverwrites(channel.guild, ticket.ownerId, config).map((item) => {
    if (item.id === ticket.ownerId) {
      return {
        ...item,
        allow: [
          PermissionsBitField.Flags.ViewChannel,
          PermissionsBitField.Flags.ReadMessageHistory,
          PermissionsBitField.Flags.AttachFiles,
          PermissionsBitField.Flags.EmbedLinks,
        ],
        deny: [PermissionsBitField.Flags.SendMessages],
      };
    }
    return item;
  });

  await channel.permissionOverwrites.set(overwrites);

  if (config?.archiveCategoryId) {
    await channel.setParent(config.archiveCategoryId).catch(() => null);
  }

  await channel.setName(`archived-${sanitizeChannelPart(ticket.ticketCode)}`).catch(() => null);
  updateTicket(channel.id, { archived: true, closed: true });

  await channel.send(`Тикет архивирован пользователем <@${actorId}>.`);
}

async function closeTicketChannel(channel, ticket, actorId, reason) {
  await sendTranscriptToLog(channel, ticket, actorId, reason || "Тикет закрыт");

  const config = getGuildConfig(ticket.guildId);
  const overwrites = buildPermissionOverwrites(channel.guild, ticket.ownerId, config).map((item) => {
    if (item.id === ticket.ownerId) {
      return {
        ...item,
        allow: [PermissionsBitField.Flags.ViewChannel, PermissionsBitField.Flags.ReadMessageHistory],
        deny: [PermissionsBitField.Flags.SendMessages],
      };
    }
    return item;
  });

  await channel.permissionOverwrites.set(overwrites);
  await channel.setName(`closed-${sanitizeChannelPart(ticket.ticketCode)}`).catch(() => null);
  updateTicket(channel.id, { closed: true });

  await channel.send(`Тикет закрыт пользователем <@${actorId}>.${reason ? ` Причина: ${reason}` : ""}`);
}

async function sendOrderPanel(guild, config) {
  if (!config?.orderChannelId) {
    throw new Error("В config/guild-config.json не указан orderChannelId.");
  }

  const channel = await guild.channels.fetch(config.orderChannelId).catch(() => null);
  if (!channel) {
    throw new Error("Канал #создать-заказ не найден.");
  }

  await sendBotMessage(channel, buildOrderPanel(), { bannerKey: "order_panel" });
  return channel;
}

async function assignEditor(channel, ticket, member, actorId) {
  const config = getGuildConfig(ticket.guildId);
  await channel.permissionOverwrites.edit(member, {
    ViewChannel: true,
    SendMessages: true,
    ReadMessageHistory: true,
    AttachFiles: true,
    EmbedLinks: true,
  });

  const updated = updateTicket(channel.id, { assignedEditorId: member.id });
  await ensureStatusMessage(channel, updated);

  if (config?.readyOrdersChannelId) {
    const readyChannel = await channel.guild.channels.fetch(config.readyOrdersChannelId).catch(() => null);
    if (readyChannel) {
      await readyChannel.send(`На заказ ${ticket.ticketCode} назначен монтажёр <@${member.id}>.`);
    }
  }

  await channel.send(`На заказ назначен монтажёр <@${member.id}>. Назначил: <@${actorId}>.`);
}

function buildStatusSelectMenu() {
  return new ActionRowBuilder().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId("staff_status_select")
      .setPlaceholder("Выберите новый статус")
      .addOptions(STATUS_OPTIONS),
  );
}

async function ensureTicketChannel(interaction) {
  const ticket = getTicketByChannelId(interaction.channelId);
  if (!ticket) {
    throw new Error("Эта команда работает только внутри тикета.");
  }
  return ticket;
}

async function handleSetupRoles(interaction) {
  const adminRole = interaction.options.getRole("admin_role");
  const managerRole = interaction.options.getRole("manager_role");
  const editorRole = interaction.options.getRole("editor_role");

  const updated = upsertGuildConfig(interaction.guildId, {
    adminRoleIds: adminRole ? [adminRole.id] : [],
    managerRoleIds: managerRole ? [managerRole.id] : [],
    editorRoleIds: editorRole ? [editorRole.id] : [],
  });

    await replyToInteraction(interaction, {
      content: [
        "Роли сохранены.",
        `Admins: ${updated.adminRoleIds?.length ? updated.adminRoleIds.map((id) => `<@&${id}>`).join(", ") : "не заданы"}`,
      `Managers: ${updated.managerRoleIds?.length ? updated.managerRoleIds.map((id) => `<@&${id}>`).join(", ") : "не заданы"}`,
      `Editors: ${updated.editorRoleIds?.length ? updated.editorRoleIds.map((id) => `<@&${id}>`).join(", ") : "не заданы"}`,
    ].join("\n"),
    ephemeral: true,
  });
}

async function handleCommand(interaction) {
  const config = getGuildConfig(interaction.guildId);
  const memberIsStaff = isStaffMember(interaction.member, config);

  if (interaction.commandName === "setup-roles") {
    if (!interaction.memberPermissions.has(PermissionsBitField.Flags.ManageGuild)) {
      throw new Error("Для этой команды нужны права администратора.");
    }
    await handleSetupRoles(interaction);
    return;
  }

  if (interaction.commandName === "send-panel") {
    if (!memberIsStaff) {
      throw new Error("Только стафф может отправлять панель заказа.");
    }
    await publishTemplateInConfiguredChannel(
      interaction,
      config?.orderChannelId,
      buildOrderPanel(),
      "Панель заказа",
      "order_panel",
    );
    return;
  }

  if (interaction.commandName === "order") {
    const type = interaction.options.getString("type", true);
    const { channel } = await createTicketChannel(interaction.guild, interaction.member, type, "slash_command");
    await interaction.reply({
      content: `Тикет создан: ${channel}`,
      ephemeral: true,
    });
    return;
  }

  if (interaction.commandName === "status") {
    const currentTicket = getTicketByChannelId(interaction.channelId);
    if (currentTicket) {
      await replyToInteraction(interaction, { embeds: [buildStatusEmbed(currentTicket)], ephemeral: true });
      return;
    }

    const ownTicket = listTickets().find(
      (ticket) => ticket.guildId === interaction.guildId && ticket.ownerId === interaction.user.id && !ticket.closed,
    );

    if (!ownTicket) {
      await interaction.reply({ content: "У вас нет активных тикетов на этом сервере.", ephemeral: true });
      return;
    }

    await replyToInteraction(interaction, { embeds: [buildStatusEmbed(ownTicket)], ephemeral: true });
    return;
  }

  if (["assign", "setprice", "ticket-status", "payment-confirm", "revision", "deliver", "archive", "transcript"].includes(interaction.commandName) && !memberIsStaff) {
    throw new Error("Эта команда доступна только стаффу.");
  }

  if (interaction.commandName === "assign") {
    const ticket = await ensureTicketChannel(interaction);
    const user = interaction.options.getUser("user", true);
    const member = await interaction.guild.members.fetch(user.id);
    await assignEditor(interaction.channel, ticket, member, interaction.user.id);
    await interaction.reply({ content: `${user} назначен исполнителем.`, ephemeral: true });
    return;
  }

  if (interaction.commandName === "setprice") {
    const ticket = await ensureTicketChannel(interaction);
    const amount = interaction.options.getInteger("amount", true);
    const prepaymentPercent = interaction.options.getInteger("prepayment_percent") ?? 50;
    const method = interaction.options.getString("method") || "карта / СБП / ЮMoney / Boosty / другое";
    const prepaymentAmount = Math.round((amount * prepaymentPercent) / 100);

    const updated = updateTicket(interaction.channelId, {
      price: {
        amount,
        prepaymentPercent,
        prepaymentAmount,
        method,
        confirmed: false,
      },
    });

    await ensureStatusMessage(interaction.channel, updated);
    await replyToInteraction(interaction, {
      content: `Цена сохранена: ${formatMoney(amount)}. Предоплата: ${formatMoney(prepaymentAmount)}.`,
      ephemeral: true,
    });
    return;
  }

  if (interaction.commandName === "ticket-status") {
    const ticket = await ensureTicketChannel(interaction);
    const status = interaction.options.getString("status", true);
    await updateTicketStatus(interaction.channel, ticket, status, interaction.user.id);
    await interaction.reply({ content: "Статус обновлён.", ephemeral: true });
    return;
  }

  if (interaction.commandName === "payment-confirm") {
    const ticket = await ensureTicketChannel(interaction);
    const updated = updateTicket(interaction.channelId, {
      price: {
        ...(ticket.price || {}),
        confirmed: true,
      },
    });
    await updateTicketStatus(interaction.channel, updated, "in_progress", interaction.user.id, "Оплата подтверждена.");
    await interaction.reply({ content: "Оплата отмечена как полученная.", ephemeral: true });
    return;
  }

  if (interaction.commandName === "revision") {
    const ticket = await ensureTicketChannel(interaction);
    const paid = interaction.options.getBoolean("paid") ?? false;
    const revisionsUsed = (ticket.revisionsUsed || 0) + 1;
    const note = paid
      ? `Дополнительная правка — платно. Сейчас правок: ${revisionsUsed}.`
      : `Правка ${revisionsUsed}/${ticket.freeRevisions || 2}.`;

    const updated = updateTicket(interaction.channelId, { revisionsUsed });
    await ensureStatusMessage(interaction.channel, updated);
    await interaction.reply({ content: note, ephemeral: false });
    return;
  }

  if (interaction.commandName === "deliver") {
    const ticket = await ensureTicketChannel(interaction);
    const link = interaction.options.getString("link", true);
    const note = interaction.options.getString("note");

    await updateTicketStatus(interaction.channel, ticket, "client_review", interaction.user.id, "Работа отправлена клиенту.");
    await sendBotMessage(interaction.channel, {
      content: `<@${ticket.ownerId}>`,
      embeds: [
        new EmbedBuilder()
          .setColor(0x16a34a)
          .setTitle("Ваш заказ готов")
          .setDescription("Проверьте видео и напишите, нужны ли правки.")
          .addFields({ name: "Ссылка", value: link, inline: false }, { name: "Комментарий", value: formatAnswer(note), inline: false }),
      ],
      components: [buildClientReviewRow()],
    });

    await interaction.reply({ content: "Клиент уведомлён о готовности заказа.", ephemeral: true });
    return;
  }

  if (interaction.commandName === "close") {
    const ticket = await ensureTicketChannel(interaction);
    if (interaction.user.id !== ticket.ownerId && !memberIsStaff) {
      throw new Error("Вы не можете закрыть этот тикет.");
    }
    const reason = interaction.options.getString("reason");
    await closeTicketChannel(interaction.channel, ticket, interaction.user.id, reason);
    await interaction.reply({ content: "Тикет закрыт.", ephemeral: true });
    return;
  }

  if (interaction.commandName === "archive") {
    const ticket = await ensureTicketChannel(interaction);
    await archiveTicketChannel(interaction.channel, ticket, interaction.user.id, "Архивировано через slash-команду");
    await interaction.reply({ content: "Тикет архивирован.", ephemeral: true });
    return;
  }

  if (interaction.commandName === "transcript") {
    const ticket = await ensureTicketChannel(interaction);
    const attachment = await generateTranscript(interaction.channel, ticket);
    await interaction.reply({ content: "Лог текущего тикета:", files: [attachment], ephemeral: true });
  }
}

async function handleButton(interaction) {
  const config = getGuildConfig(interaction.guildId);
  const memberIsStaff = isStaffMember(interaction.member, config);

  if (interaction.customId.startsWith("create_ticket:")) {
    const type = interaction.customId.split(":")[1];
    const { channel } = await createTicketChannel(interaction.guild, interaction.member, type, "panel_button");
    await interaction.reply({ content: `Тикет создан: ${channel}`, ephemeral: true });
    return;
  }

  const ticket = getTicketByChannelId(interaction.channelId);
  if (!ticket) {
    throw new Error("Этот элемент управления доступен только внутри тикета.");
  }

  if (interaction.customId === "ticket_confirm") {
    if (interaction.user.id !== ticket.ownerId) {
      throw new Error("Подтвердить заказ может только клиент.");
    }

    const updated = updateTicket(interaction.channelId, {
      awaitingConfirmation: false,
      status: "awaiting_review",
    });

    await ensureStatusMessage(interaction.channel, updated);
    await updateInteraction(interaction, {
      content: `Заказ подтверждён клиентом <@${ticket.ownerId}>.`,
      embeds: [buildSummaryEmbed(updated)],
      components: [],
    });
    await announceStaffPanel(interaction.channel, updated, interaction.user.id);
    return;
  }

  if (interaction.customId === "ticket_form_open") {
    if (interaction.user.id !== ticket.ownerId) {
      throw new Error("Анкету может заполнять только клиент.");
    }

    if (!ticket.formActive) {
      throw new Error("Анкета уже завершена.");
    }

    await interaction.showModal(buildOrderStepModal(ticket));
    return;
  }

  if (interaction.customId === "ticket_restart") {
    if (interaction.user.id !== ticket.ownerId) {
      throw new Error("Изменить анкету может только клиент.");
    }

    updateTicket(interaction.channelId, {
      answers: {},
      formStep: 0,
      formActive: true,
      awaitingConfirmation: false,
    });

    await sendOrUpdateFormPrompt(interaction.channel, getTicketByChannelId(interaction.channelId));
    await updateInteraction(interaction, {
      content: "Анкета сброшена. Откройте её заново кнопкой в тикете.",
      embeds: [],
      components: [],
    });
    return;
  }

  if (interaction.customId === "ticket_cancel") {
    if (interaction.user.id !== ticket.ownerId) {
      throw new Error("Отменить заказ может только клиент.");
    }

    const updated = updateTicket(interaction.channelId, {
      awaitingConfirmation: false,
      status: "cancelled",
      closed: true,
    });
    await ensureStatusMessage(interaction.channel, updated);
    await updateInteraction(interaction, {
      content: "Заказ отменён клиентом.",
      embeds: [buildSummaryEmbed(updated)],
      components: [],
    });
    await closeTicketChannel(interaction.channel, updated, interaction.user.id, "Клиент отменил заказ");
    return;
  }

  if (!memberIsStaff && !["client_accept", "client_revision"].includes(interaction.customId)) {
    throw new Error("Эта кнопка доступна только стаффу.");
  }

  if (interaction.customId === "staff_claim") {
    const updated = updateTicket(interaction.channelId, { claimedBy: interaction.user.id });
    await ensureStatusMessage(interaction.channel, updated);
    await interaction.reply({ content: `Заказ взял <@${interaction.user.id}>.`, ephemeral: false });
    return;
  }

  if (interaction.customId === "staff_assign") {
    const modal = new ModalBuilder().setCustomId("modal_assign_editor").setTitle("Назначить монтажёра");
    const userInput = new TextInputBuilder()
      .setCustomId("editor_user")
      .setLabel("Укажите ID пользователя или вставьте mention")
      .setStyle(TextInputStyle.Short)
      .setRequired(true);
    modal.addComponents(new ActionRowBuilder().addComponents(userInput));
    await interaction.showModal(modal);
    return;
  }

  if (interaction.customId === "staff_set_price") {
    const modal = new ModalBuilder().setCustomId("modal_set_price").setTitle("Выставить цену");
    modal.addComponents(
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId("amount")
          .setLabel("Полная сумма заказа, ₽")
          .setStyle(TextInputStyle.Short)
          .setRequired(true),
      ),
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId("prepayment_percent")
          .setLabel("Предоплата в процентах")
          .setStyle(TextInputStyle.Short)
          .setValue("50")
          .setRequired(true),
      ),
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId("method")
          .setLabel("Способ оплаты")
          .setStyle(TextInputStyle.Short)
          .setValue("карта / СБП / ЮMoney / Boosty / другое")
          .setRequired(true),
      ),
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId("free_revisions")
          .setLabel("Сколько бесплатных правок входит")
          .setStyle(TextInputStyle.Short)
          .setValue(String(ticket.freeRevisions || 2))
          .setRequired(true),
      ),
    );
    await interaction.showModal(modal);
    return;
  }

  if (interaction.customId === "staff_send_invoice") {
    await interaction.deferReply({ ephemeral: true });
    await sendInvoice(interaction.channel, ticket, interaction.user.id);
    await editInteractionReply(interaction, "Счёт отправлен клиенту.");
    return;
  }

  if (interaction.customId === "staff_status") {
    await replyToInteraction(interaction, {
      content: "Выберите новый статус:",
      components: [buildStatusSelectMenu()],
      ephemeral: true,
    });
    return;
  }

  if (interaction.customId === "staff_payment_confirm") {
    const updated = updateTicket(interaction.channelId, {
      price: {
        ...(ticket.price || {}),
        confirmed: true,
      },
    });
    await updateTicketStatus(interaction.channel, updated, "in_progress", interaction.user.id, "Оплата подтверждена.");
    await interaction.reply({ content: "Оплата подтверждена.", ephemeral: true });
    return;
  }

  if (interaction.customId === "staff_close") {
    await closeTicketChannel(interaction.channel, ticket, interaction.user.id, "Закрыто через кнопку");
    await interaction.reply({ content: "Тикет закрыт.", ephemeral: true });
    return;
  }

  if (interaction.customId === "staff_archive") {
    await archiveTicketChannel(interaction.channel, ticket, interaction.user.id, "Архивировано через кнопку");
    await interaction.reply({ content: "Тикет архивирован.", ephemeral: true });
    return;
  }

  if (interaction.customId === "staff_transcript") {
    const attachment = await generateTranscript(interaction.channel, ticket);
    await interaction.reply({ content: "Лог текущего тикета:", files: [attachment], ephemeral: true });
    return;
  }

  if (interaction.customId === "client_accept") {
    if (interaction.user.id !== ticket.ownerId) {
      throw new Error("Эта кнопка доступна только клиенту.");
    }
    const updated = await updateTicketStatus(interaction.channel, ticket, "completed", interaction.user.id, "Клиент принял работу.");
    await replyToInteraction(interaction, {
      content: "Спасибо за заказ. Если будет желание, оставьте отзыв в канале `#отзывы`.",
      ephemeral: false,
    });
    updateTicket(interaction.channelId, updated);
    return;
  }

  if (interaction.customId === "client_revision") {
    if (interaction.user.id !== ticket.ownerId) {
      throw new Error("Эта кнопка доступна только клиенту.");
    }
    const modal = new ModalBuilder().setCustomId("modal_client_revision").setTitle("Запрос правок");
    modal.addComponents(
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId("what_fix")
          .setLabel("Что именно исправить?")
          .setStyle(TextInputStyle.Paragraph)
          .setRequired(true),
      ),
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId("timecodes")
          .setLabel("Таймкоды")
          .setStyle(TextInputStyle.Short)
          .setRequired(false),
      ),
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId("extra_notes")
          .setLabel("Дополнительные пожелания")
          .setStyle(TextInputStyle.Paragraph)
          .setRequired(false),
      ),
    );
    await interaction.showModal(modal);
  }
}

async function handleModal(interaction) {
  const config = getGuildConfig(interaction.guildId);
  const ticket = getTicketByChannelId(interaction.channelId);
  if (!ticket) {
    throw new Error("Форма работает только в тикет-канале.");
  }

  if (interaction.customId === "modal_ticket_form") {
    if (interaction.user.id !== ticket.ownerId) {
      throw new Error("Анкету может заполнять только клиент.");
    }

    const steps = getQuestionSteps(ticket.type);
    const currentStep = steps[ticket.formStep] || [];
    const nextAnswers = { ...(ticket.answers || {}) };

    for (const question of currentStep) {
      nextAnswers[question.key] = interaction.fields.getTextInputValue(question.key);
    }

    const nextStep = ticket.formStep + 1;
    const isFinished = nextStep >= steps.length;
    const updated = updateTicket(interaction.channelId, {
      answers: nextAnswers,
      formStep: nextStep,
      formActive: !isFinished,
    });

    if (isFinished) {
      await sendSummary(interaction.channel, updated);
      await replyToInteraction(interaction, {
        content: "Анкета полностью заполнена. Проверьте summary заказа ниже.",
        ephemeral: true,
      });
      return;
    }

    await sendOrUpdateFormPrompt(interaction.channel, updated);
    await replyToInteraction(interaction, {
      content: "Анкета сохранена. Проверьте summary заказа ниже.",
      ephemeral: true,
    });
    return;
  }

  if (interaction.customId === "modal_client_revision") {
    if (interaction.user.id !== ticket.ownerId) {
      throw new Error("Форма правок доступна только клиенту.");
    }

    const revisionDetails = [
      `Что исправить: ${interaction.fields.getTextInputValue("what_fix")}`,
      `Таймкоды: ${interaction.fields.getTextInputValue("timecodes") || "Не указаны"}`,
      `Пожелания: ${interaction.fields.getTextInputValue("extra_notes") || "Нет"}`,
    ].join("\n");

    const updated = updateTicket(interaction.channelId, {
      lastRevisionRequest: {
        at: new Date().toISOString(),
        text: revisionDetails,
      },
    });

    await updateTicketStatus(interaction.channel, updated, "details", interaction.user.id, "Клиент отправил правки.");
    await replyToInteraction(interaction, {
      content: "Запрос на правки отправлен. Менеджер или монтажёр продолжит работу в этом тикете.",
      ephemeral: false,
    });
    return;
  }

  if (!isStaffMember(interaction.member, config)) {
    throw new Error("Эта форма доступна только стаффу.");
  }

  if (interaction.customId === "modal_assign_editor") {
    const rawValue = interaction.fields.getTextInputValue("editor_user");
    const userId = rawValue.replace(/\D/g, "");
    if (!userId) {
      throw new Error("Не удалось определить ID пользователя.");
    }

    const member = await interaction.guild.members.fetch(userId);
    await assignEditor(interaction.channel, ticket, member, interaction.user.id);
    await interaction.reply({ content: `${member.user.tag} назначен исполнителем.`, ephemeral: true });
    return;
  }

  if (interaction.customId === "modal_set_price") {
    const amount = Number(interaction.fields.getTextInputValue("amount"));
    const prepaymentPercent = Number(interaction.fields.getTextInputValue("prepayment_percent"));
    const method = interaction.fields.getTextInputValue("method");
    const freeRevisions = Number(interaction.fields.getTextInputValue("free_revisions"));

    if (!Number.isFinite(amount) || !Number.isFinite(prepaymentPercent)) {
      throw new Error("Сумма и процент предоплаты должны быть числами.");
    }

    const prepaymentAmount = Math.round((amount * prepaymentPercent) / 100);
    const updated = updateTicket(interaction.channelId, {
      price: {
        amount,
        prepaymentPercent,
        prepaymentAmount,
        method,
        confirmed: false,
      },
      freeRevisions: Number.isFinite(freeRevisions) ? freeRevisions : ticket.freeRevisions || 2,
    });

    await ensureStatusMessage(interaction.channel, updated);
    await replyToInteraction(interaction, {
      content: `Цена сохранена: ${formatMoney(amount)}. Предоплата: ${formatMoney(prepaymentAmount)}.`,
      ephemeral: true,
    });
    return;
  }
}

async function handleSelectMenu(interaction) {
  const config = getGuildConfig(interaction.guildId);
  if (!isStaffMember(interaction.member, config)) {
    throw new Error("Это меню доступно только стаффу.");
  }

  const ticket = getTicketByChannelId(interaction.channelId);
  if (!ticket) {
    throw new Error("Меню работает только в тикете.");
  }

  if (interaction.customId === "staff_status_select") {
    const nextStatus = interaction.values[0];
    await updateTicketStatus(interaction.channel, ticket, nextStatus, interaction.user.id);
    await updateInteraction(interaction, {
      content: `Новый статус: ${getStatusLabel(nextStatus)}`,
      components: [],
    });
  }
}

client.once(Events.ClientReady, async (readyClient) => {
  console.log(`Бот запущен как ${readyClient.user.tag}`);
  await registerCommands();
});

client.on(Events.GuildCreate, async (guild) => {
  await guild.commands.set(commands).catch(() => null);
});

client.on(Events.InteractionCreate, async (interaction) => {
  try {
    if (interaction.isChatInputCommand()) {
      await handleCommand(interaction);
      return;
    }

    if (interaction.isButton()) {
      await handleButton(interaction);
      return;
    }

    if (interaction.isModalSubmit()) {
      await handleModal(interaction);
      return;
    }

    if (interaction.isStringSelectMenu()) {
      await handleSelectMenu(interaction);
    }
  } catch (error) {
    console.error(error);
    const content = error.message || "Произошла ошибка при обработке действия.";

    if (interaction.deferred || interaction.replied) {
      await followUpInteraction(interaction, { content, ephemeral: true }).catch(() => null);
      return;
    }

    await replyToInteraction(interaction, { content, ephemeral: true }).catch(() => null);
  }
});

client.login(DISCORD_TOKEN);
