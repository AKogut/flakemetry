import { idSchema } from '@flakemetry/contracts'

export const isId = (value: string): boolean => idSchema.safeParse(value).success
