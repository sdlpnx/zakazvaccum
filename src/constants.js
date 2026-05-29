const ORDER_TYPES = {
  edit: {
    label: "Эдит",
    emoji: "🎬",
    channelPrefix: "edit",
  },
  movie: {
    label: "Мувик",
    emoji: "🎮",
    channelPrefix: "movie",
  },
  question: {
    label: "Вопрос",
    emoji: "❓",
    channelPrefix: "question",
  },
};

const TICKET_STATUSES = {
  awaiting_review: {
    label: "🟡 Ожидает проверки",
    short: "Ожидает проверки",
  },
  details: {
    label: "🔵 Обсуждение деталей",
    short: "Обсуждение деталей",
  },
  awaiting_payment: {
    label: "🟣 Ожидает оплаты",
    short: "Ожидает оплаты",
  },
  in_progress: {
    label: "🟠 В работе",
    short: "В работе",
  },
  client_review: {
    label: "🟢 На проверке у клиента",
    short: "На проверке у клиента",
  },
  completed: {
    label: "✅ Завершён",
    short: "Завершён",
  },
  cancelled: {
    label: "🔴 Отменён",
    short: "Отменён",
  },
};

const STATUS_OPTIONS = Object.entries(TICKET_STATUSES).map(([value, item]) => ({
  label: item.short,
  value,
  description: item.label,
}));

const DEFAULT_CHANNEL_BLUEPRINT = {
  infoCategoryName: "Информация",
  botCategoryName: "Бот",
  ticketsCategoryName: "🎫 Заказы",
  archiveCategoryName: "📁 Архив заказов",
  infoChannels: {
    rules: "правила",
    price: "прайс",
    portfolio: "портфолио",
    howToOrder: "как-заказать",
    reviews: "отзывы",
    orderStatus: "статус-заказов",
  },
  botChannels: {
    order: "создать-заказ",
    ticketsLog: "тикеты-лог",
    paymentsLog: "оплаты-лог",
    readyOrders: "готовые-заказы",
  },
};

const ORDER_QUESTIONS = {
  edit: [
    { key: "what", label: "Что нужно смонтировать?" },
    { key: "music", label: "Музыка: своя / подобрать?" },
    { key: "duration", label: "Длительность готового видео?" },
    { key: "references", label: "Примеры / дополнительные пожелания?" },
    { key: "material", label: "Ссылка на материал?" },
  ],
  movie: [
    { key: "what", label: "Что нужно смонтировать?" },
    { key: "music", label: "Музыка: своя / подобрать?" },
    { key: "duration", label: "Длительность готового видео?" },
    { key: "references", label: "Примеры / дополнительные пожелания?" },
    { key: "material", label: "Ссылка на материал?" },
  ],
  question: [
    { key: "subject", label: "Коротко: по какому вопросу вы обращаетесь?" },
    { key: "details", label: "Опишите вопрос подробнее." },
    { key: "contacts", label: "Как с вами удобнее связаться, если понадобится?" },
  ],
};

const DEFAULT_RULES_TEXT = [
  "Предоплата по заказу обычно составляет 50%.",
  "Срочные заказы могут требовать 100% оплату до начала работы.",
  "В стоимость обычно входит 1-3 бесплатные правки в зависимости от тарифа.",
  "Мелкие правки: текст, цвет, отдельные эффекты, громкость.",
  "Глобальные правки: смена музыки, перестройка структуры, другой стиль.",
  "Дополнительные или глобальные правки оплачиваются отдельно.",
  "После завершения заказа тикет архивируется, а лог сохраняется.",
];

const DEFAULT_PRICE_TEXT = [
  "🎬 Simple Edit — от 500₽",
  "⚡ Dynamic Edit — от 1000₽",
  "🔥 Pro Movie — от 2000₽",
  "🎥 Cinematic Movie — от 3000₽",
  "🚀 Срочный заказ — +30–100% к цене в зависимости от срока.",
];

module.exports = {
  DEFAULT_CHANNEL_BLUEPRINT,
  DEFAULT_PRICE_TEXT,
  DEFAULT_RULES_TEXT,
  ORDER_QUESTIONS,
  ORDER_TYPES,
  STATUS_OPTIONS,
  TICKET_STATUSES,
};
