import { render } from '@testing-library/react'
import { describe, expect, test } from 'vitest'
import { RichText } from '../src/richtext.tsx'

describe('RichText', () => {
  test('draws paragraphs, lists, bold and code, and never HTML', () => {
    const { container } = render(<RichText text={'**What it does**\n- checks `NotPaid`\n- returns 409\n\n1. one\n2. two\n\n<b>raw</b> stays text'} />)
    expect(container.querySelector('p strong')?.textContent).toBe('What it does')
    expect([...container.querySelectorAll('ul li')].map(li => li.textContent)).toEqual(['checks NotPaid', 'returns 409'])
    expect(container.querySelector('ul code')?.textContent).toBe('NotPaid')
    expect(container.querySelectorAll('ol li')).toHaveLength(2)
    expect(container.querySelector('b')).toBeNull()
    expect(container.textContent).toContain('<b>raw</b> stays text')
  })
})
