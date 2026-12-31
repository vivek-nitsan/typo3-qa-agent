<?php

declare(strict_types=1);

namespace Nitsan\QaAgent\Command;

use Symfony\Component\Console\Command\Command;
use Symfony\Component\Console\Input\InputInterface;
use Symfony\Component\Console\Input\InputOption;
use Symfony\Component\Console\Output\OutputInterface;
use TYPO3\CMS\Core\Core\Bootstrap;
use TYPO3\CMS\Core\Core\Environment;
use TYPO3\CMS\Core\Database\ConnectionPool;
use TYPO3\CMS\Core\DataHandling\DataHandler;
use TYPO3\CMS\Core\Utility\GeneralUtility;

final class FixtureCommand extends Command
{
    protected function configure(): void
    {
        $this
            ->setDescription('Create tagged QA records via DataHandler or verify saved DB values')
            ->addOption('action', 'a', InputOption::VALUE_REQUIRED, 'Action: create-page | create-ce | verify')
            ->addOption('run-id', 'r', InputOption::VALUE_OPTIONAL, 'QA run ID tag')
            ->addOption('pid', 'p', InputOption::VALUE_OPTIONAL, 'Parent page UID', '1')
            ->addOption('ctype', 'c', InputOption::VALUE_OPTIONAL, 'Content element CType', 'text')
            ->addOption('title', 't', InputOption::VALUE_OPTIONAL, 'Page title or CE header')
            ->addOption('fields', 'f', InputOption::VALUE_OPTIONAL, 'JSON object of additional field values', '{}')
            ->addOption('table', null, InputOption::VALUE_OPTIONAL, 'Table name for verify action', 'tt_content')
            ->addOption('uid', null, InputOption::VALUE_OPTIONAL, 'Record UID for verify action');
    }

    protected function execute(InputInterface $input, OutputInterface $output): int
    {
        $action = (string)$input->getOption('action');

        if ($action === 'verify') {
            return $this->verifyRecord($input, $output);
        }

        if (Environment::getContext()->isProduction()) {
            $output->writeln((string)json_encode([
                'ok' => false,
                'error' => 'Refusing to write QA fixtures in Production context.',
            ]));
            return Command::FAILURE;
        }

        $runId = trim((string)$input->getOption('run-id'));
        if ($runId === '') {
            $output->writeln((string)json_encode([
                'ok' => false,
                'error' => '--run-id is required for write actions.',
            ]));
            return Command::FAILURE;
        }

        Bootstrap::initializeBackendAuthentication();
        $tag = '[QA-AGENT ' . $runId . ']';
        $pid = (int)$input->getOption('pid');
        $extraFields = json_decode((string)$input->getOption('fields'), true);
        if (!is_array($extraFields)) {
            $extraFields = [];
        }

        $dataHandler = GeneralUtility::makeInstance(DataHandler::class);
        $newKey = 'NEW_QA_' . bin2hex(random_bytes(4));

        if ($action === 'create-page') {
            $title = trim((string)($input->getOption('title') ?? ''));
            if (!str_contains($title, $tag)) {
                $title = trim($tag . ' ' . ($title !== '' ? $title : 'QA Test Page'));
            }
            $record = array_merge([
                'pid' => $pid,
                'doktype' => 1,
                'hidden' => 0,
                'title' => $title,
                'slug' => '/qa-agent-' . strtolower(preg_replace('/[^a-zA-Z0-9-]+/', '-', $runId) ?? $runId),
            ], $extraFields);

            $dataHandler->start(['pages' => [$newKey => $record]], []);
            $dataHandler->process_datamap();

            if ($dataHandler->errorLog !== []) {
                $output->writeln((string)json_encode(['ok' => false, 'errors' => $dataHandler->errorLog]));
                return Command::FAILURE;
            }

            $uid = (int)($dataHandler->substNEWwithIDs[$newKey] ?? 0);
            $output->writeln((string)json_encode([
                'ok' => true,
                'action' => 'create-page',
                'uid' => $uid,
                'pid' => $pid,
                'title' => $title,
                'slug' => $record['slug'],
            ], JSON_PRETTY_PRINT));
            return Command::SUCCESS;
        }

        if ($action === 'create-ce') {
            $ctype = (string)$input->getOption('ctype');
            $header = trim((string)($input->getOption('title') ?? ''));
            if (!str_contains($header, $tag)) {
                $header = trim($tag . ' ' . ($header !== '' ? $header : $ctype));
            }
            $record = array_merge([
                'pid' => $pid,
                'colPos' => 0,
                'CType' => $ctype,
                'header' => $header,
                'hidden' => 0,
            ], $extraFields);

            $dataHandler->start(['tt_content' => [$newKey => $record]], []);
            $dataHandler->process_datamap();

            if ($dataHandler->errorLog !== []) {
                $output->writeln((string)json_encode(['ok' => false, 'errors' => $dataHandler->errorLog]));
                return Command::FAILURE;
            }

            $uid = (int)($dataHandler->substNEWwithIDs[$newKey] ?? 0);
            $output->writeln((string)json_encode([
                'ok' => true,
                'action' => 'create-ce',
                'uid' => $uid,
                'pid' => $pid,
                'ctype' => $ctype,
                'header' => $header,
            ], JSON_PRETTY_PRINT));
            return Command::SUCCESS;
        }

        $output->writeln((string)json_encode(['ok' => false, 'error' => 'Unknown action: ' . $action]));
        return Command::FAILURE;
    }

    private function verifyRecord(InputInterface $input, OutputInterface $output): int
    {
        $table = (string)$input->getOption('table');
        if (!in_array($table, ['pages', 'tt_content'], true)) {
            $output->writeln((string)json_encode(['ok' => false, 'error' => 'Unsupported table: ' . $table]));
            return Command::FAILURE;
        }
        $uid = (int)$input->getOption('uid');
        if ($uid <= 0) {
            $output->writeln((string)json_encode(['ok' => false, 'error' => 'Valid --uid is required']));
            return Command::FAILURE;
        }

        $conn = GeneralUtility::makeInstance(ConnectionPool::class)->getConnectionForTable($table);
        $row = $conn->select(['*'], $table, ['uid' => $uid])->fetchAssociative();
        $output->writeln((string)json_encode([
            'ok' => $row !== false,
            'table' => $table,
            'uid' => $uid,
            'record' => $row !== false ? $row : null,
        ], JSON_PRETTY_PRINT));
        return Command::SUCCESS;
    }
}
