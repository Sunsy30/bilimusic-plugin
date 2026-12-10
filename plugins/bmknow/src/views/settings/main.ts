import './style.css'
import {mount} from 'svelte'
import App from './App.svelte'

const target = document.querySelector<HTMLElement>('#app')
if (target === null) throw new Error('settings view requires #app')

mount(App, {target})
