import { mountManualCapture } from './manual-capture';
import { mount } from 'svelte';
import Foundation from '@earlier/ui';

const target = document.getElementById('app');
if (!target) throw new Error('Missing popup mount');
mount(Foundation, { target });

mountManualCapture(target);
