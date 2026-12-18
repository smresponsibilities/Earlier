import { mount } from 'svelte';
import Foundation from './Demo.svelte';

const target = document.getElementById('app');
if (!target) throw new Error('Missing demo mount');
mount(Foundation, { target });
