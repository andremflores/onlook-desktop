import base from './base';
import type { Configuration, TargetConfiguration } from 'electron-builder';

const config: Configuration = {
    ...base,
    mac: {
        ...base.mac,
        target: [
            {
                target: 'zip',
                arch: ['arm64'],
            } as TargetConfiguration,
        ],
    },
};

export default config;
