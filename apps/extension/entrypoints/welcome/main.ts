import { mount } from 'svelte';
import Welcome from './Welcome.svelte';
const target = document.getElementById('app');
if (!target) throw new Error('Missing welcome mount');
mount(Welcome, { target });
