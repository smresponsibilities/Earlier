import { mount } from 'svelte';
import Foundation from '@earlier/ui';

const target = document.getElementById('app');
if (!target) throw new Error('Missing demo mount');
mount(Foundation, { target });
