export const telegramCommands = [
  { command: "start", description: "查看使用方式" },
  { command: "list", description: "查看通知状态与专题订阅" },
  { command: "open_notif", description: "接收所有交易员的仓位异动" },
  { command: "close_notif", description: "关闭此聊天的自动通知" },
] as const;
