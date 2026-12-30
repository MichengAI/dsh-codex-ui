import type { Context } from '@deepseek-ai/cordis'
import type { ReactElement } from 'react'
export function install(ctx: Context): void
export function independentAvailable(): boolean
export function SettingsCard(props: { ctx?: Context }): ReactElement | null
