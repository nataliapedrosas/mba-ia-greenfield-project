// Runs the operations against the storage from inside the Compose network.
export const STORAGE_CLIENT = Symbol('STORAGE_CLIENT');
// Only signs URLs: the host of the public endpoint is part of the signature.
export const STORAGE_SIGNING_CLIENT = Symbol('STORAGE_SIGNING_CLIENT');
