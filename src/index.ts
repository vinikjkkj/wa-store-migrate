export type { AdapterCapabilities, DomainCapabilities, IrDomain, StoreAdapter } from '@adapter'
export { ALL_DOMAINS } from '@adapter'

export type {
    IrAddress,
    IrAppStateSyncKey,
    IrContact,
    IrDeviceList,
    IrGroupSender,
    IrIdentity,
    IrKeyPair,
    IrKyberPreKey,
    IrLidMapping,
    IrLTHashState,
    IrMessageSecret,
    IrPreKey,
    IrPrivacyToken,
    IrSenderKeyDistribution,
    IrSenderKeyRecord,
    IrServer,
    IrSessionRecord,
    IrSessionScope,
    IrSignedIdentity,
    IrSignedPreKey,
    LibId,
    WaSnapshot,
    WaSnapshotMutable
} from '@ir'
export {
    SnapshotValidationError,
    assertValidSnapshot,
    emptySnapshot,
    irAddressKey,
    irGroupSenderKey,
    parseIrAddressKey,
    validateSnapshot
} from '@ir'
export type { ValidationIssue } from '@ir'

export type {
    AdapterRef,
    LossReportEntry,
    MigrateArgs,
    MigrateArgsByLib,
    MigrateResult
} from '@migrate'
export { migrate, planLosses } from '@migrate'

export type { LibInput, LibOutput, LibShapeMap, LibWriteOptions } from '@adapters/registry'
export { ADAPTERS } from '@adapters/registry'

export type { JsonSerializableLib, WaSnapshotJson } from '@api'
export { snapshot } from '@api'
export type {
    IrAppStateSyncKeyJson,
    IrIdentityJson,
    IrKeyPairJson,
    IrKyberPreKeyJson,
    IrLTHashStateJson,
    IrMessageSecretJson,
    IrPreKeyJson,
    IrPrivacyTokenJson,
    IrSenderKeyDistributionJson,
    IrSenderKeyRecordJson,
    IrSessionRecordJson,
    IrSignedIdentityJson,
    IrSignedPreKeyJson
} from '@ir/json'
export type { BuildSnapshotInit, SnapshotBuilder } from '@ir/builder'
export { buildSnapshot } from '@ir/builder'

export {
    asBytes,
    asOptionalBytes,
    bufferJsonReplacer,
    bufferJsonReviver,
    bytesEqual,
    coerceBufferJson,
    encodeBufferJson,
    encodeBytesAsBase64,
    ensurePrefixed33,
    fromBase64,
    parseLibsignalAddress,
    stripPrefix33,
    toBase64,
    toLibsignalAddress
} from '@codec'

export {
    baileysAdapter,
    type BaileysAuthSnapshot,
    baileysFileName,
    type BaileysKeyType,
    type BaileysWriteOptions,
    parseBaileysFileName
} from '@adapters/baileys'
export { zapoAdapter, type ZapoStoreSnapshot } from '@adapters/zapo'
export { whatsmeowAdapter, type WhatsmeowSnapshot } from '@adapters/whatsmeow'
export { hypermeowAdapter, type HypermeowSnapshot } from '@adapters/hypermeow'
export { waWebAdapter, type WaWebSnapshot } from '@adapters/wa-web'
export {
    whatsappRustAdapter,
    type WhatsappRustInput,
    type WhatsappRustSnapshot,
    type WhatsappRustWriteOptions
} from '@adapters/whatsapp-rust'
