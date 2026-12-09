import { createIndexer } from '@gregskril/evm-indexer'

import { BaseRegistrarAbi } from '../abis/BaseRegistrarAbi'
import { NameWrapperAbi } from '../abis/NameWrapperAbi'
import { RegistrarControllerV1Abi } from '../abis/RegistrarControllerV1Abi'
import { RegistrarControllerV2Abi } from '../abis/RegistrarControllerV2Abi'
import { RegistrarControllerV3Abi } from '../abis/RegistrarControllerV3Abi'
import { RegistryAbi } from '../abis/RegistryAbi'
import { schema } from './schema'

const env = process.env

// Comma-separated list of archive RPC URLs. Requests fail over in order.
const rpc = (env.RPC_URL ?? '').split(',').map((s) => s.trim()).filter(Boolean)
if (rpc.length === 0) throw new Error('RPC_URL is required (one or more comma-separated archive RPC URLs)')

// For local testing against a non-archive RPC: START_BACK=5000 starts every
// contract 5000 blocks before the head. Never set this in production.
const startBack = env.START_BACK ? -Number(env.START_BACK) : undefined
const start = (block: number) => startBack ?? block
// Stop at a fixed block instead of following the head (benchmarks and parity checks).
const stopAtBlock = env.STOP_BLOCK ? Number(env.STOP_BLOCK) : undefined

export const indexer = createIndexer({
  chains: {
    mainnet: { id: 1, rpc, ws: env.WS_URL || undefined, stopAtBlock },
  },
  // Postgres in production, a SQLite file otherwise.
  database: env.DATABASE_URL ?? env.DATABASE_PATH ?? 'ens.db',
  databaseSchema: env.DATABASE_SCHEMA,
  // The build id hashes handler source, but not helpers they import (src/utils.ts) or ABIs
  // imported from elsewhere. Bump this when those change in a way that affects indexed data.
  version: env.INDEXER_VERSION ?? '1',
  schema,
  contracts: {
    Registry: {
      abi: RegistryAbi,
      address: '0x00000000000C2E074eC69A0dFb2997BA6C7d2e1e',
      chain: 'mainnet',
      startBlock: start(9380380),
    },
    BaseRegistrar: {
      abi: BaseRegistrarAbi,
      address: '0x57f1887a8BF19b14fC0dF6Fd9B2acc9Af147eA85',
      chain: 'mainnet',
      startBlock: start(9380410),
    },
    RegistrarControllerV1: {
      abi: RegistrarControllerV1Abi,
      address: '0x283Af0B28c62C092C9727F1Ee09c02CA627EB7F5',
      chain: 'mainnet',
      startBlock: start(9380471),
    },
    RegistrarControllerV2: {
      abi: RegistrarControllerV2Abi,
      address: '0x253553366Da8546fC250F225fe3d25d0C782303b',
      chain: 'mainnet',
      startBlock: start(16925618),
    },
    RegistrarControllerV3: {
      abi: RegistrarControllerV3Abi,
      address: '0x59E16fcCd424Cc24e280Be16E11Bcd56fb0CE547',
      chain: 'mainnet',
      startBlock: start(22764821),
    },
    NameWrapper: {
      abi: NameWrapperAbi,
      address: '0xD4416b13d2b3a9aBae7AcD5D6C2BbDBE25686401',
      chain: 'mainnet',
      startBlock: start(16925608),
    },
  },
})
