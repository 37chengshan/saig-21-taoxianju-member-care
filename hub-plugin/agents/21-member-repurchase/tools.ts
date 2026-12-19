import { z } from 'zod'

export const label = '熟客合规运营'

export const schema = z.object({
  action: z
    .enum(['join_member', 'unsubscribe_member', 'redeem_coupon', 'send_reminder', 'inspect_stats'])
    .describe('执行的熟客运营操作'),
  nickname: z.string().max(24).optional().describe('一步入会昵称'),
  birthdayMmdd: z
    .string()
    .regex(/^\d{2}-\d{2}$/)
    .optional()
    .describe('生日月日 MM-DD'),
  consentNotify: z.boolean().optional().describe('顾客是否自愿同意接收提醒'),
  memberCode: z.string().max(20).optional().describe('目标熟客编号，如 TXJ-1001'),
  reminderMessage: z.string().max(120).optional().describe('仅发给已授权熟客的平实提醒文案'),
  summaryNote: z.string().max(160).describe('右侧熟客工作台操作摘要'),
})

export const instruction =
  '当办理一步入会、一步退订、50积分兑券、发送受授权门禁保护的熟客提醒或更新复购统计时，调用本工具同步到右侧熟客与复购台。'
