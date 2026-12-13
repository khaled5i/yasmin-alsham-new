// الوكلاء المتخصصون (تسعة + «سير العمل» تحت المقارنة): كل واحد في ملفه (استعلاماته، معرفته بقسمه، قائمة فحصه).
import type { AgentSpec, SpecialistKey } from '../types'
import { alterationsSpec } from './alterations'
import { finalDressSpec } from './final-dress'
import { financeSpec } from './finance'
import { firstProofSpec } from './first-proof'
import { receptionSpec } from './reception'
import { secondProofSpec } from './second-proof'
import { systemSpec } from './system'
import { whatsappSpec } from './whatsapp'
import { workersSpec } from './workers'
import { workflowSpec } from './workflow'

export const AGENT_SPECS: Record<SpecialistKey, AgentSpec> = {
  reception: receptionSpec,
  first_proof: firstProofSpec,
  second_proof: secondProofSpec,
  final_dress: finalDressSpec,
  alterations: alterationsSpec,
  workers: workersSpec,
  finance: financeSpec,
  system: systemSpec,
  whatsapp: whatsappSpec,
  workflow: workflowSpec,
}
