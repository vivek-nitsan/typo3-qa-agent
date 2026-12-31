<?php

$EM_CONF[$_EXTKEY] = [
    'title' => 'TYPO3 QA Agent Companion',
    'description' => 'CLI commands for TYPO3 Backend QA/QC Agent discovery, fixtures, and cleanup.',
    'category' => 'misc',
    'author' => 'Vivek Solanki',
    'author_company' => 'NITSAN / T3Planet',
    'state' => 'beta',
    'version' => '1.0.0',
    // Classic (non-Composer) installs autoload classes from here.
    'autoload' => [
        'psr-4' => [
            'Nitsan\\QaAgent\\' => 'Classes/',
        ],
    ],
    'constraints' => [
        'depends' => [
            'typo3' => '12.4.0-14.9.99',
        ],
        'conflicts' => [],
        'suggests' => [],
    ],
];
