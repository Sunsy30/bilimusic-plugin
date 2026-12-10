import {createMemoryIndexStore} from './store.js'
import {defineIndexStoreContractTests} from './store.test-support.js'

defineIndexStoreContractTests('memory index store', () => Promise.resolve(createMemoryIndexStore()))
