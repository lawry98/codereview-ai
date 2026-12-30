// @vitest-environment jsdom
import { useState } from 'react';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { Disclosure } from '@/components/ui/disclosure';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';

describe('Switch', () => {
  it('is named by its label and toggles from the keyboard', async () => {
    const onChange = vi.fn();
    render(
      <>
        <label htmlFor="mode">Multi-agent review</label>
        <Switch id="mode" aria-describedby="note" onCheckedChange={onChange} />
        <p id="note">Slower.</p>
      </>,
    );
    const control = screen.getByRole('switch', { name: 'Multi-agent review' });
    expect(control).not.toBeChecked();
    expect(control).toHaveAccessibleDescription('Slower.');

    const user = userEvent.setup();
    await user.tab();
    expect(control).toHaveFocus();
    await user.keyboard(' ');
    expect(control).toBeChecked();
    await user.keyboard('{Enter}');
    expect(control).not.toBeChecked();
    expect(onChange.mock.calls).toEqual([[true], [false]]);
  });

  it('does nothing while disabled', async () => {
    const onChange = vi.fn();
    render(<Switch aria-label="Shortcuts" disabled onCheckedChange={onChange} />);
    await userEvent.setup().click(screen.getByRole('switch'));
    expect(onChange).not.toHaveBeenCalled();
  });
});

describe('Input', () => {
  it('passes its invalid state and message on', () => {
    render(
      <>
        <Input aria-label="URL" aria-invalid aria-describedby="error" />
        <p id="error">Not a GitHub URL.</p>
      </>,
    );
    expect(screen.getByRole('textbox', { name: 'URL' })).toBeInvalid();
    expect(screen.getByRole('textbox')).toHaveAccessibleDescription('Not a GitHub URL.');
  });
});

describe('DropdownMenu', () => {
  function Filter() {
    const [chosen, setChosen] = useState<string[]>([]);
    const toggle = (value: string) => (on: boolean) =>
      setChosen((current) => (on ? [...current, value] : current.filter((other) => other !== value)));
    return (
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="quiet">Category</Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent>
          <DropdownMenuCheckboxItem meta={2} checked={chosen.includes('bug')} onCheckedChange={toggle('bug')}>
            Bug
          </DropdownMenuCheckboxItem>
          <DropdownMenuCheckboxItem meta={0} checked={chosen.includes('security')} onCheckedChange={toggle('security')}>
            Security
          </DropdownMenuCheckboxItem>
          <DropdownMenuItem>Clear</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    );
  }

  it('opens from the keyboard, lets several boxes be ticked, and gives focus back on Esc', async () => {
    render(<Filter />);
    const user = userEvent.setup();
    const trigger = screen.getByRole('button', { name: 'Category' });
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    trigger.focus();
    await user.keyboard('{Enter}');

    const menu = await screen.findByRole('menu', { name: 'Category' });
    await waitFor(() => expect(within(menu).getByRole('menuitemcheckbox', { name: 'Bug 2' })).toHaveFocus());
    await user.keyboard('{Enter}');
    expect(within(menu).getByRole('menuitemcheckbox', { name: 'Bug 2' })).toBeChecked();
    await user.keyboard('{ArrowDown}{Enter}');
    expect(within(menu).getByRole('menuitemcheckbox', { name: 'Security 0' })).toBeChecked();
    expect(within(menu).getByRole('menuitemcheckbox', { name: 'Bug 2' })).toBeChecked();

    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument());
    expect(trigger).toHaveFocus();
  });

  it('closes after a plain action', async () => {
    render(<Filter />);
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Category' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Clear' }));
    await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument());
  });
});

describe('Dialog', () => {
  it('names the dialog, moves focus in, and gives it back on Esc', async () => {
    render(
      <Dialog>
        <DialogTrigger asChild>
          <Button>Shortcuts</Button>
        </DialogTrigger>
        <DialogContent>
          <DialogTitle>Keyboard shortcuts</DialogTitle>
          <DialogDescription>For the review page.</DialogDescription>
        </DialogContent>
      </Dialog>,
    );
    const user = userEvent.setup();
    const trigger = screen.getByRole('button', { name: 'Shortcuts' });
    await user.click(trigger);
    const dialog = await screen.findByRole('dialog', { name: 'Keyboard shortcuts' });
    expect(dialog).toHaveAccessibleDescription('For the review page.');
    expect(dialog).toContainElement(document.activeElement as HTMLElement);
    expect(within(dialog).getByRole('button', { name: 'Close' })).toBeInTheDocument();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(trigger).toHaveFocus();
  });
});

describe('Tabs', () => {
  it('moves with the arrow keys and shows one panel', async () => {
    render(
      <Tabs defaultValue="changes">
        <TabsList aria-label="Source">
          <TabsTrigger value="changes">Changes</TabsTrigger>
          <TabsTrigger value="activity">Activity</TabsTrigger>
        </TabsList>
        <TabsContent value="changes">The diff</TabsContent>
        <TabsContent value="activity">The steps</TabsContent>
      </Tabs>,
    );
    const user = userEvent.setup();
    await user.tab();
    expect(screen.getByRole('tab', { name: 'Changes' })).toHaveFocus();
    await user.keyboard('{ArrowRight}');
    expect(screen.getByRole('tab', { name: 'Activity' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tabpanel', { name: 'Activity' })).toHaveTextContent('The steps');
    expect(screen.queryByText('The diff')).not.toBeInTheDocument();
  });
});

describe('Tabs with a mouse', () => {
  const tabs = (onValueChange?: (value: string) => void, value?: string) => (
    <Tabs value={value} defaultValue={value === undefined ? 'changes' : undefined} onValueChange={onValueChange}>
      <TabsList aria-label="Source">
        <TabsTrigger value="changes">Changes</TabsTrigger>
        <TabsTrigger value="activity">Activity</TabsTrigger>
      </TabsList>
    </Tabs>
  );
  const tab = (name: string) => screen.getByRole('tab', { name });

  it('change when the press is over, so moving away calls it off', async () => {
    const onValueChange = vi.fn();
    render(tabs(onValueChange));
    const user = userEvent.setup();
    await user.pointer({ keys: '[MouseLeft>]', target: tab('Activity') });
    expect(tab('Activity')).toHaveAttribute('aria-selected', 'false');
    await user.pointer({ keys: '[/MouseLeft]', target: document.body });
    expect(tab('Activity')).toHaveAttribute('aria-selected', 'false');
    await user.click(tab('Activity'));
    expect(tab('Activity')).toHaveAttribute('aria-selected', 'true');
    expect(tab('Activity')).toHaveFocus();
    expect(onValueChange).toHaveBeenCalledExactlyOnceWith('activity');
  });

  it('change back with a click on a tab that kept the focus', async () => {
    const onValueChange = vi.fn();
    const { rerender } = render(tabs(onValueChange, 'changes'));
    act(() => tab('Changes').focus());
    // A key of the page went to the other one.
    rerender(tabs(onValueChange, 'activity'));
    await userEvent.click(tab('Changes'));
    expect(onValueChange).toHaveBeenCalledExactlyOnceWith('changes');
  });
});

describe('Disclosure', () => {
  it('is a native details element, closed until asked', async () => {
    render(
      <Disclosure summary="Left out" meta="1 dropped, 1 merged">
        <p>f3</p>
      </Disclosure>,
    );
    const details = screen.getByText('Left out').closest('details')!;
    expect(details.open).toBe(false);
    expect(within(details).getByText('1 dropped, 1 merged').closest('summary')).not.toBeNull();
    await userEvent.setup().click(screen.getByText('Left out'));
    expect(details.open).toBe(true);
  });

  it('can start open', () => {
    render(
      <Disclosure summary="Run details" open>
        <p>16 steps</p>
      </Disclosure>,
    );
    expect(screen.getByText('16 steps')).toBeVisible();
  });
});
